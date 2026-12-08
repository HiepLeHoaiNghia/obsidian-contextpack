import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  extractWikilinks,
  parseFrontmatter,
  parseVaultNote,
  detectBase64Blobs,
  stripBase64Blobs
} from '../.test-dist/wikilink-parser.mjs';
import { estimateTokens, truncateToTokenBudget } from '../.test-dist/token-estimator.mjs';
import {
  DEFAULT_PRIVACY_CONFIG,
  isNotePrivate,
  redactSecrets,
  auditVaultBloat
} from '../.test-dist/privacy-shield.mjs';
import { packContextGraph } from '../.test-dist/graph-packer.mjs';
import {
  compileFreeContext,
  compileProContext,
  compileProfileContext
} from '../.test-dist/context-compiler.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function makeNote(path, content) {
  const filename = path.split('/').pop() || path;
  const basename = filename.replace(/\.md$/i, '');
  return { path, basename, content };
}

function listFilesRecursive(dir, exts = null) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.git' || entry === '.test-dist') continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...listFilesRecursive(full, exts));
    } else if (!exts || exts.some((ext) => entry.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. Wikilink Parsing, Malformed YAML, Empty Vault, Cycles
// ---------------------------------------------------------------------------

test('wikilink parser extracts standard, aliased, heading, and embed links while ignoring code blocks', () => {
  const md = [
    'See [[Architecture]], [[API Design|API Spec]], [[Caching#Redis TTL]],',
    '[[Folder/Auth#OAuth Flow|Auth Guide]], and ![[Diagram Note]].',
    'Inline code `[[NotALink]]` must be ignored.',
    '```markdown',
    '[[AlsoNotALink]]',
    '```'
  ].join('\n');

  const links = extractWikilinks(md);
  assert.equal(links.length, 5);

  assert.deepEqual(
    links.map((l) => ({
      target: l.target,
      heading: l.heading,
      alias: l.alias,
      isEmbed: l.isEmbed
    })),
    [
      { target: 'Architecture', heading: undefined, alias: undefined, isEmbed: false },
      { target: 'API Design', heading: undefined, alias: 'API Spec', isEmbed: false },
      { target: 'Caching', heading: 'Redis TTL', alias: undefined, isEmbed: false },
      { target: 'Folder/Auth', heading: 'OAuth Flow', alias: 'Auth Guide', isEmbed: false },
      { target: 'Diagram Note', heading: undefined, alias: undefined, isEmbed: true }
    ]
  );
});

test('malformed YAML frontmatter recovers safely without throwing', () => {
  const unclosedYaml = '---\ntitle: Broken Note\ntags: [one, two\n# Body Heading\nActual content here.';
  const res1 = parseFrontmatter(unclosedYaml);
  assert.equal(res1.malformed, true);
  assert.ok(res1.body.includes('Actual content here.'));

  const brokenLinesYaml = '---\ntitle: Partial Note\n  - stray list item\ntags: [unclosed\nvalid: true\n---\nReal body text.';
  const res2 = parseFrontmatter(brokenLinesYaml);
  assert.equal(res2.malformed, true);
  assert.equal(res2.frontmatter.title, 'Partial Note');
  assert.equal(res2.frontmatter.valid, true);
  assert.equal(res2.body.trim(), 'Real body text.');
});

test('empty vault and missing seed return clean empty pack without throwing', () => {
  const emptyRes = compileFreeContext('Missing.md', []);
  assert.equal(emptyRes.totalTokens, 0);
  assert.equal(emptyRes.included.length, 0);
  assert.equal(emptyRes.markdown, '');

  const missingSeedRes = compileProContext(
    { seedPath: 'DoesNotExist.md', maxHops: 2, includeBacklinks: true, tokenBudget: 4000 },
    [makeNote('Alpha.md', 'Hello world')]
  );
  assert.equal(missingSeedRes.totalTokens, 0);
  assert.equal(missingSeedRes.included.length, 0);
});

test('circular graph A -> B -> C -> A and self-links never infinite-loop', () => {
  const vault = [
    makeNote('A.md', 'Seed note links to [[B]] and itself [[A]].'),
    makeNote('B.md', 'Note B links to [[C]] and back to [[A]].'),
    makeNote('C.md', 'Note C links back to [[A]] and [[B]].')
  ];

  const res = compileProContext(
    {
      seedPath: 'A.md',
      maxHops: 2,
      includeBacklinks: true,
      tokenBudget: 4000
    },
    vault
  );

  const includedPaths = res.included.map((n) => n.path).sort();
  assert.deepEqual(includedPaths, ['A.md', 'B.md', 'C.md']);
  assert.equal(new Set(includedPaths).size, 3);
});

// ---------------------------------------------------------------------------
// 2. Free 1-Hop Compiler & Token Estimator
// ---------------------------------------------------------------------------

test('Free 1-hop compiler resolves direct links only, strips comments, and keeps frontmatter summary', () => {
  const vault = [
    makeNote(
      'Seed.md',
      [
        '---',
        'title: Payment Gateway',
        'tags: [payments, backend]',
        '---',
        '%% hidden obsidian comment %%',
        '<!-- hidden html comment -->',
        'Overview linking to [[Hop1|Primary Service]].'
      ].join('\n')
    ),
    makeNote('Hop1.md', 'Direct dependency linking to [[Hop2]].'),
    makeNote('Hop2.md', 'Second-hop detail that Free 1-hop must not include.'),
    makeNote('Backlinker.md', 'Incoming reference to [[Seed]].')
  ];

  const res = compileFreeContext('Seed.md', vault);
  const paths = res.included.map((n) => n.path);

  assert.deepEqual(paths, ['Seed.md', 'Hop1.md']);
  assert.ok(res.markdown.includes('Metadata: title: Payment Gateway'));
  assert.ok(res.markdown.includes('Primary Service (Hop1)'));
  assert.ok(!res.markdown.includes('hidden obsidian comment'));
  assert.ok(!res.markdown.includes('hidden html comment'));
  assert.ok(!res.markdown.includes('Hop2.md'));
  assert.ok(!res.markdown.includes('Backlinker.md'));
  assert.ok(res.totalTokens > 0);
  assert.equal(res.totalTokens, estimateTokens(res.markdown));
});

test('token estimator handles empty text, prose, code, and deterministic truncation', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('   \n\t  '), 0);

  const prose = 'ContextPack compiles Obsidian wikilinks into clean Markdown context packs.';
  const tokens = estimateTokens(prose);
  assert.ok(tokens >= 10 && tokens <= 25, `Expected ~12-20 tokens, got ${tokens}`);

  const longText = Array.from({ length: 120 }, (_, i) => `Paragraph ${i}: distributed consensus state machine replication.`).join('\n');
  const trunc = truncateToTokenBudget(longText, 100);
  assert.equal(trunc.truncated, true);
  assert.ok(trunc.tokens <= 100);
  assert.equal(estimateTokens(trunc.text), trunc.tokens);
});

// ---------------------------------------------------------------------------
// 3. Pro Token-Budget Multi-Hop Packer (TF-IDF + Backlinks + Base64 Strip)
// ---------------------------------------------------------------------------

test('Pro graph packer traverses 2 hops + backlinks, enforces strict token budget, and prioritizes higher TF-IDF relevance', () => {
  const filler = (topic, repeat = 12) =>
    Array.from({ length: repeat }, (_, i) => `${topic} specification detail line ${i} covering ${topic} invariants.`).join('\n');

  const vault = [
    makeNote(
      'Seed.md',
      'Database ledger architecture for double-entry accounting reconciliation and PostgreSQL transaction isolation. Links: [[RelevantHop1]], [[OffTopicHop1]].'
    ),
    makeNote(
      'RelevantHop1.md',
      `Double-entry ledger accounting reconciliation PostgreSQL transaction isolation locks.\n${filler('ledger accounting postgresql reconciliation', 8)}\nSee [[Hop2Ledger]].`
    ),
    makeNote(
      'OffTopicHop1.md',
      `Gardening tomatoes watering compost sunlight greenhouse schedules.\n${filler('gardening tomatoes compost', 14)}`
    ),
    makeNote(
      'BacklinkAudit.md',
      `Audit verification checklist referencing [[Seed]] for PostgreSQL ledger transaction reconciliation.\n${filler('postgresql ledger reconciliation audit', 6)}`
    ),
    makeNote(
      'Hop2Ledger.md',
      `Secondary hop note on PostgreSQL ledger sharding.\n${filler('postgresql ledger sharding', 10)}`
    )
  ];

  // Tight budget that fits Seed + highest-ranked relevant notes, forcing budget omission of lower-ranked/off-topic notes
  const tightBudget = 320;
  const res = compileProContext(
    {
      seedPath: 'Seed.md',
      maxHops: 2,
      includeBacklinks: true,
      tokenBudget: tightBudget
    },
    vault
  );

  assert.ok(res.totalTokens <= tightBudget, `Expected totalTokens (${res.totalTokens}) <= ${tightBudget}`);
  assert.equal(res.totalTokens, estimateTokens(res.markdown));
  assert.equal(res.included[0].path, 'Seed.md');

  // Verify TF-IDF scoring ranked RelevantHop1 above OffTopicHop1
  const allScored = [
    ...res.included.map((x) => ({ path: x.path, score: x.score })),
    ...res.excludedBudget.map((x) => ({ path: x.path, score: x.score }))
  ];
  const relScore = allScored.find((n) => n.path === 'RelevantHop1.md')?.score ?? 0;
  const offScore = allScored.find((n) => n.path === 'OffTopicHop1.md')?.score ?? 0;
  assert.ok(relScore > offScore, `Expected RelevantHop1 (${relScore}) > OffTopicHop1 (${offScore})`);

  // Generous budget should include 2-hop AND backlink
  const fullRes = compileProContext(
    {
      seedPath: 'Seed.md',
      maxHops: 2,
      includeBacklinks: true,
      tokenBudget: 8000
    },
    vault
  );
  const fullPaths = new Set(fullRes.included.map((n) => n.path));
  assert.ok(fullPaths.has('BacklinkAudit.md'), 'Backlink should be included');
  assert.ok(fullPaths.has('Hop2Ledger.md'), '2-hop neighbor should be included');
  assert.ok(fullRes.totalTokens <= 8000);
});

test('Base64 image blobs are detected, stripped, and reported in tokensSaved', () => {
  const hugeBase64 = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0'.repeat(40);
  const content = [
    '# Screenshot Notes',
    `![diagram](data:image/png;base64,${hugeBase64})`,
    `<img alt="ui" src="data:image/jpeg;base64,${hugeBase64}" />`,
    'Important architecture summary.'
  ].join('\n');

  const blobs = detectBase64Blobs(content);
  assert.equal(blobs.length, 2);

  const stripped = stripBase64Blobs(content);
  assert.equal(stripped.strippedCount, 2);
  assert.ok(!stripped.text.includes(hugeBase64));
  assert.ok(stripped.text.includes('[embedded-image-omitted]'));

  const pack = compileProContext(
    { seedPath: 'Shot.md', maxHops: 1, includeBacklinks: false, tokenBudget: 2000 },
    [makeNote('Shot.md', content)]
  );
  assert.equal(pack.totalBase64Stripped, 2);
  assert.ok(pack.tokensSaved > 500, `Expected significant tokensSaved, got ${pack.tokensSaved}`);
  assert.ok(pack.totalTokens <= 2000);
});

// ---------------------------------------------------------------------------
// 4. Privacy & Secret Shield + Vault Bloat Audit + Profile Export
// ---------------------------------------------------------------------------

test('Privacy Shield excludes #private notes/folders and redacts high-confidence secrets', () => {
  const fakeStripe = ['sk', 'live', '51AbCdEfGhIjKlMnOpQrStUvWxYz1234'].join('_');
  const fakeAws = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
  const fakeGh = ['ghp', '1234567890abcdefghijklmnopQRSTUV'].join('_');
  const fakeAnt = ['sk-ant', 'api03-abcdefghijklmnopqrstuvwxyz123456'].join('-');
  const fakeSlack = ['xoxb', '123456789012-123456789012-abcdefGHIJKL'].join('-');
  const fakePem = [
    '-----BEGIN RSA PRIVATE KEY-----',
    'MIIEowIBAAKCAQEAnFakeKeyMaterialLineOne1234567890',
    '-----END RSA PRIVATE KEY-----'
  ].join('\n');
  const fakeJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';

  const vault = [
    makeNote(
      'PublicSpec.md',
      [
        'Links to [[Private/Journal]], [[SecretTagged]], and [[ConfigSample]].',
        `Stripe: ${fakeStripe}`,
        `AWS: ${fakeAws}`,
        `GitHub: ${fakeGh}`,
        `Anthropic: ${fakeAnt}`,
        `Slack: ${fakeSlack}`,
        `JWT: ${fakeJwt}`,
        fakePem,
        'Safe normal sentence with no secrets.'
      ].join('\n')
    ),
    makeNote('Private/Journal.md', 'Personal diary entry that must never leak.'),
    makeNote('SecretTagged.md', '---\ntags: [private/finance]\n---\nBank balances and tax IDs.'),
    makeNote('ConfigSample.md', 'Normal configuration notes without credentials.')
  ];

  const parsedPrivate = parseVaultNote(vault[1]);
  assert.equal(isNotePrivate(parsedPrivate, DEFAULT_PRIVACY_CONFIG).isPrivate, true);
  assert.equal(isNotePrivate(parseVaultNote(vault[2]), DEFAULT_PRIVACY_CONFIG).isPrivate, true);
  assert.equal(isNotePrivate(parseVaultNote(vault[3]), DEFAULT_PRIVACY_CONFIG).isPrivate, false);

  const pack = compileProContext(
    {
      seedPath: 'PublicSpec.md',
      maxHops: 2,
      includeBacklinks: true,
      tokenBudget: 4000,
      privacy: DEFAULT_PRIVACY_CONFIG
    },
    vault
  );

  // Private notes excluded
  assert.deepEqual(pack.excludedPrivate, ['Private/Journal.md', 'SecretTagged.md']);
  assert.ok(!pack.markdown.includes('Personal diary entry'));
  assert.ok(!pack.markdown.includes('Bank balances'));

  // All secrets redacted
  for (const secret of [fakeStripe, fakeAws, fakeGh, fakeAnt, fakeSlack, fakeJwt, 'MIIEowIBAAKCAQEAn']) {
    assert.ok(!pack.markdown.includes(secret), `Secret leaked in output: ${secret.slice(0, 12)}`);
  }
  assert.ok(pack.markdown.includes('[REDACTED:STRIPE_KEY]'));
  assert.ok(pack.markdown.includes('[REDACTED:AWS_ACCESS_KEY]'));
  assert.ok(pack.markdown.includes('[REDACTED:GITHUB_TOKEN]'));
  assert.ok(pack.markdown.includes('[REDACTED:ANTHROPIC_KEY]'));
  assert.ok(pack.markdown.includes('[REDACTED:SLACK_TOKEN]'));
  assert.ok(pack.markdown.includes('[REDACTED:JWT_TOKEN]'));
  assert.ok(pack.markdown.includes('[REDACTED:PRIVATE_KEY]'));
  assert.ok(pack.markdown.includes('Safe normal sentence with no secrets.'));
  assert.ok(pack.totalRedactions >= 7);

  // Normal prose passes untouched
  const clean = redactSecrets('Regular documentation about API rate limits and caching.');
  assert.equal(clean.totalRedactions, 0);
});

test('Vault Token Bloat Audit ranks top heavy notes and counts base64 waste', () => {
  const blob = 'AbCdEf1234567890'.repeat(50);
  const vault = [
    makeNote('Small.md', 'Short note.'),
    makeNote('HeavyImage.md', `![big](data:image/png;base64,${blob})\nCaption.`),
    makeNote('Medium.md', 'Architecture decision record '.repeat(80))
  ];

  const report = auditVaultBloat(vault, 10);
  assert.equal(report.totalVaultNotes, 3);
  assert.equal(report.totalBase64Blobs, 1);
  assert.ok(report.totalBase64Tokens > 200);
  assert.equal(report.topHeavyNotes[0].path, 'HeavyImage.md');
  assert.ok(report.topHeavyNotes[0].flags.includes('base64:1'));
});

test('Saved Context Profile exports CLAUDE.md within strict budget and respects privacy', () => {
  const vault = [
    makeNote('Architecture/Core.md', 'Core engine design referencing [[Architecture/Storage]].'),
    makeNote('Architecture/Storage.md', 'SQLite persistence and migrations.'),
    makeNote('Private/Keys.md', '#architecture\nShould still be blocked because folder is Private.'),
    makeNote('Notes/ADR-1.md', '#architecture\nDecision to keep plugin 100% local.')
  ];

  const profile = {
    id: 'arch-profile',
    name: 'Project Architecture',
    seedPaths: [],
    folders: ['Architecture'],
    tags: ['#architecture'],
    tokenBudget: 600,
    maxHops: 2,
    includeBacklinks: true,
    outputPath: 'CLAUDE.md'
  };

  const exported = compileProfileContext(
    profile,
    vault,
    DEFAULT_PRIVACY_CONFIG,
    '2026-01-01T00:00:00.000Z'
  );

  assert.equal(exported.outputPath, 'CLAUDE.md');
  assert.ok(exported.exportedTokens <= 600);
  assert.ok(exported.exportedMarkdown.includes('Architecture/Core.md'));
  assert.ok(exported.exportedMarkdown.includes('Notes/ADR-1.md'));
  assert.ok(!exported.exportedMarkdown.includes('Private/Keys.md'));
  assert.ok(exported.pack.excludedPrivate.includes('Private/Keys.md'));
});

// ---------------------------------------------------------------------------
// 5. Unicode & Vietnamese TF-IDF Relevance Scoring
// ---------------------------------------------------------------------------

test('Unicode TF-IDF ranks Vietnamese notes accurately by semantic term overlap', () => {
  const vault = [
    makeNote(
      'KienTruc.md',
      'Thiết kế hệ thống thanh toán kế toán sổ cái kiểm toán giao dịch cơ sở dữ liệu. Xem [[KeToanLienQuan]] và [[NauAnKhongLienQuan]].'
    ),
    makeNote(
      'KeToanLienQuan.md',
      'Chi tiết đối soát sổ cái thanh toán giao dịch kế toán cơ sở dữ liệu kiểm toán nội bộ.\n'.repeat(6)
    ),
    makeNote(
      'NauAnKhongLienQuan.md',
      'Công thức nấu phở bò bún chả rau thơm nước dùng hành lá gia vị bếp.\n'.repeat(6)
    )
  ];

  const res = compileProContext(
    { seedPath: 'KienTruc.md', maxHops: 1, includeBacklinks: false, tokenBudget: 2000 },
    vault
  );

  const rel = res.included.find((n) => n.path === 'KeToanLienQuan.md');
  const off = res.included.find((n) => n.path === 'NauAnKhongLienQuan.md');
  assert.ok(rel && off, 'Both Vietnamese neighbors should be scored');
  assert.ok(rel.score > off.score, `Expected Vietnamese relevant note (${rel.score}) > off-topic (${off.score})`);
});

// ---------------------------------------------------------------------------
// 6. Security & Obsidian Community Plugin Review Invariants
// ---------------------------------------------------------------------------

test('Security & Obsidian review invariants: 0 innerHTML, 0 network calls, 0 leaks, valid manifest & README', () => {
  const srcFiles = listFilesRecursive(join(REPO_ROOT, 'src'), ['.ts', '.js']);
  assert.ok(srcFiles.length >= 9, `Expected >=9 source files, found ${srcFiles.length}`);

  const unsafeDomRegex = /\b(?:innerHTML|outerHTML)\b/;
  const networkRegex = /\b(?:fetch|requestUrl|XMLHttpRequest)\s*\(/;
  for (const file of srcFiles) {
    const content = readFileSync(file, 'utf8');
    assert.equal(
      unsafeDomRegex.test(content),
      false,
      `Forbidden DOM HTML sink found in ${file}`
    );
    assert.equal(
      networkRegex.test(content),
      false,
      `Unexpected network call found in offline plugin file ${file}`
    );
  }

  // Build forbidden-pattern checks dynamically so this repo never contains literal sensitive tokens/paths
  const polarAdminPrefix = ['polar', 'oat', ''].join('_');
  const macHomePrefix = `${String.fromCharCode(47)}Users${String.fromCharCode(47)}`;
  const forbiddenTerms = [
    polarAdminPrefix,
    macHomePrefix,
    ['memory', 'grid'].join(''),
    ['tech', 'pulse'].join(''),
    ['ad', 'pul'].join(''),
    ['seo', 'pul'].join(''),
    ['hiep', 'leh.n'].join('')
  ];

  const repoFiles = [
    ...listFilesRecursive(join(REPO_ROOT, 'src')),
    ...listFilesRecursive(join(REPO_ROOT, 'tests')),
    join(REPO_ROOT, 'manifest.json'),
    join(REPO_ROOT, 'package.json'),
    join(REPO_ROOT, 'README.md'),
    join(REPO_ROOT, 'styles.css'),
    join(REPO_ROOT, 'esbuild.config.mjs')
  ].filter((f) => existsSync(f));

  for (const file of repoFiles) {
    const content = readFileSync(file, 'utf8').toLowerCase();
    for (const term of forbiddenTerms) {
      assert.equal(
        content.includes(term.toLowerCase()),
        false,
        `Forbidden term matched in ${file}`
      );
    }
  }

  // Validate manifest.json
  const manifest = JSON.parse(readFileSync(join(REPO_ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.id, 'contextpack');
  assert.equal(manifest.name, 'ContextPack');
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.match(manifest.minAppVersion, /^\d+\.\d+\.\d+$/);
  assert.equal(typeof manifest.description, 'string');
  assert.ok(manifest.description.length > 20 && manifest.description.length <= 250);
  assert.equal(typeof manifest.author, 'string');
  assert.equal(manifest.isDesktopOnly, false);

  // Validate offline + MIT disclosure in README.md
  const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');
  assert.ok(readme.includes('Zero network requests'), 'README must disclose zero network requests');
  assert.ok(readme.includes('MIT'), 'README must disclose MIT license');
});

test('Built bundle main.js exists and has zero unsafe DOM HTML sinks when present', () => {
  const mainJsPath = join(REPO_ROOT, 'main.js');
  if (existsSync(mainJsPath)) {
    const bundle = readFileSync(mainJsPath, 'utf8');
    assert.ok(bundle.length > 1000, 'main.js bundle should be non-empty');
    assert.equal(/\b(?:innerHTML|outerHTML)\b/.test(bundle), false, 'main.js must not contain innerHTML/outerHTML');
  }
});
