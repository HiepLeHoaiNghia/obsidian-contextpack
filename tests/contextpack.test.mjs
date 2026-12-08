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
import {
  POLAR_CONFIG,
  POLAR_ERROR_CODES,
  createMemoryStorageAdapter,
  createPolarLicenseClient,
  maskLicenseKey
} from '../.test-dist/polar-license.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function makeNote(path, content) {
  const filename = path.split('/').pop() || path;
  const basename = filename.replace(/\.md$/i, '');
  return { path, basename, content };
}

function makeMockResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      if (payload === null || payload === undefined) return '';
      return typeof payload === 'string' ? payload : JSON.stringify(payload);
    }
  };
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
// 5. Polar Customer Portal License Client
// ---------------------------------------------------------------------------

test('Polar client uses expected public config and masks keys safely', () => {
  assert.equal(POLAR_CONFIG.organizationId, 'ff7676fe-8935-4c58-9bba-6f2f7f9db307');
  assert.equal(POLAR_CONFIG.apiBaseUrl, 'https://api.polar.sh/v1/customer-portal/license-keys');
  assert.equal(POLAR_CONFIG.checkoutUrl, 'https://buy.polar.sh/polar_cl_NJLl1USf2iuHngrKuc7MOSbRRT2tMJi1iKWss4IvAHf');
  assert.equal(POLAR_CONFIG.offlineGraceMs, 7 * 24 * 60 * 60 * 1000);
  assert.equal(maskLicenseKey('CTXP-1234-5678-9ABC'), 'CTXP-****-9ABC');
  assert.equal(maskLicenseKey('short'), '****');
});

test('Polar client: activate OK -> validate OK -> deactivate OK', async () => {
  let clock = 1_700_000_000_000;
  const requests = [];
  const storage = createMemoryStorageAdapter();

  const client = createPolarLicenseClient({
    storage,
    now: () => clock,
    fetchImpl: async (url, init) => {
      requests.push({ url, body: JSON.parse(init.body) });
      if (url.endsWith('/activate')) {
        return makeMockResponse(200, {
          id: 'act_123',
          license_key: { status: 'granted', expires_at: null }
        });
      }
      if (url.endsWith('/validate')) {
        return makeMockResponse(200, {
          license_key: { status: 'granted', expires_at: null },
          activation: { id: 'act_123' }
        });
      }
      if (url.endsWith('/deactivate')) {
        return makeMockResponse(204, null);
      }
      return makeMockResponse(404, { detail: 'Not found' });
    }
  });

  // Activate
  const act = await client.activateLicense('CTXP-VALID-KEY-1234');
  assert.equal(act.ok, true);
  assert.equal(act.active, true);
  assert.equal(act.license?.activationId, 'act_123');
  assert.equal(await client.isProActive(), true);
  assert.equal(requests[0].body.organization_id, POLAR_CONFIG.organizationId);

  // Validate later
  clock += 24 * 60 * 60 * 1000;
  const val = await client.validateLicense();
  assert.equal(val.ok, true);
  assert.equal(val.active, true);
  assert.equal(val.offlineGrace, false);
  assert.equal(val.license?.lastValidatedAt, clock);

  // Deactivate
  const deact = await client.deactivateLicense();
  assert.equal(deact.ok, true);
  assert.equal(deact.active, false);
  assert.equal(await client.isProActive(), false);
  assert.equal(await client.getStoredLicense(), null);
});

test('Polar client rejects invalid key (404), empty key, and activation limit reached', async () => {
  const storage = createMemoryStorageAdapter();
  const client = createPolarLicenseClient({
    storage,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.key === 'BAD-KEY') {
        return makeMockResponse(404, { detail: 'License key not found' });
      }
      if (body.key === 'FULL-SEATS') {
        return makeMockResponse(403, { detail: 'Activation limit reached for this license key' });
      }
      return makeMockResponse(500, { detail: 'Unexpected' });
    }
  });

  const emptyRes = await client.activateLicense('   ');
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.error?.code, POLAR_ERROR_CODES.INVALID_KEY);

  const notFound = await client.activateLicense('BAD-KEY');
  assert.equal(notFound.ok, false);
  assert.equal(notFound.active, false);
  assert.equal(notFound.error?.code, POLAR_ERROR_CODES.INVALID_KEY);

  const limitRes = await client.activateLicense('FULL-SEATS');
  assert.equal(limitRes.ok, false);
  assert.equal(limitRes.active, false);
  assert.equal(limitRes.error?.code, POLAR_ERROR_CODES.ACTIVATION_LIMIT_REACHED);
  assert.equal(await client.isProActive(), false);
});

test('Polar client immediately locks Pro when key is revoked or expired', async () => {
  const nowMs = 1_700_000_000_000;
  const storage = createMemoryStorageAdapter({
    [POLAR_CONFIG.storageKey]: {
      key: 'CTXP-REVOKED-KEY',
      activationId: 'act_99',
      status: 'granted',
      expiresAt: null,
      activatedAt: nowMs - 10_000,
      lastValidatedAt: nowMs - 5_000
    }
  });

  const clientRevoked = createPolarLicenseClient({
    storage,
    now: () => nowMs,
    fetchImpl: async () =>
      makeMockResponse(200, {
        license_key: { status: 'revoked', expires_at: null }
      })
  });

  const res = await clientRevoked.validateLicense();
  assert.equal(res.ok, false);
  assert.equal(res.active, false);
  assert.equal(res.error?.code, POLAR_ERROR_CODES.EXPIRED_OR_REVOKED);
  assert.equal(await clientRevoked.isProActive(), false);

  // Expired timestamp also locks Pro
  const expiredStorage = createMemoryStorageAdapter({
    [POLAR_CONFIG.storageKey]: {
      key: 'CTXP-EXPIRED-KEY',
      activationId: 'act_100',
      status: 'granted',
      expiresAt: new Date(nowMs - 1000).toISOString(),
      activatedAt: nowMs - 100_000,
      lastValidatedAt: nowMs - 50_000
    }
  });
  const clientExpired = createPolarLicenseClient({
    storage: expiredStorage,
    now: () => nowMs
  });
  assert.equal(await clientExpired.isProActive(), false);
  const status = await clientExpired.getProStatus();
  assert.equal(status.reason, POLAR_ERROR_CODES.EXPIRED_OR_REVOKED);
});

test('Polar client honors 7-day offline grace window and locks immediately once grace expires', async () => {
  const t0 = 1_700_000_000_000;
  let clock = t0;
  const storage = createMemoryStorageAdapter({
    [POLAR_CONFIG.storageKey]: {
      key: 'CTXP-OFFLINE-KEY',
      activationId: 'act_777',
      status: 'granted',
      expiresAt: null,
      activatedAt: t0,
      lastValidatedAt: t0
    }
  });

  const client = createPolarLicenseClient({
    storage,
    now: () => clock,
    fetchImpl: async () => {
      throw new Error('Network unreachable');
    }
  });

  // Day 6: within 7-day offline grace window -> active with offlineGrace: true
  clock = t0 + 6 * 24 * 60 * 60 * 1000;
  const withinGrace = await client.validateLicense();
  assert.equal(withinGrace.ok, true);
  assert.equal(withinGrace.active, true);
  assert.equal(withinGrace.offlineGrace, true);
  assert.ok((withinGrace.graceRemainingMs ?? 0) > 0);
  assert.equal(await client.isProActive(), true);

  // Day 7 + 1 second: past 7-day grace window -> locked with OFFLINE_GRACE_EXPIRED
  clock = t0 + 7 * 24 * 60 * 60 * 1000 + 1000;
  const expiredGrace = await client.validateLicense();
  assert.equal(expiredGrace.ok, false);
  assert.equal(expiredGrace.active, false);
  assert.equal(expiredGrace.error?.code, POLAR_ERROR_CODES.OFFLINE_GRACE_EXPIRED);
  assert.equal(await client.isProActive(), false);
});

// ---------------------------------------------------------------------------
// 6. Security & Obsidian Community Plugin Review Invariants
// ---------------------------------------------------------------------------

test('Security & Obsidian review invariants: 0 innerHTML/outerHTML, 0 admin tokens, 0 leaks, valid manifest & README', () => {
  const srcFiles = listFilesRecursive(join(REPO_ROOT, 'src'), ['.ts', '.js']);
  assert.ok(srcFiles.length >= 10, `Expected >=10 source files, found ${srcFiles.length}`);

  const unsafeDomRegex = /\b(?:innerHTML|outerHTML)\b/;
  for (const file of srcFiles) {
    const content = readFileSync(file, 'utf8');
    assert.equal(
      unsafeDomRegex.test(content),
      false,
      `Forbidden DOM HTML sink found in ${file}`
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
  assert.ok(manifest.description.length > 20);
  assert.equal(typeof manifest.author, 'string');
  assert.equal(manifest.isDesktopOnly, false);

  // Validate Optional Payments disclosure in README.md
  const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');
  assert.ok(readme.includes('## Optional Payments'), 'README must include Optional Payments section');
  assert.ok(readme.includes('Polar.sh'), 'README must disclose Polar.sh');
  assert.ok(readme.includes('MIT'), 'README must disclose MIT Free Core');
});

test('Built bundle main.js exists and has zero unsafe DOM HTML sinks when present', () => {
  const mainJsPath = join(REPO_ROOT, 'main.js');
  if (existsSync(mainJsPath)) {
    const bundle = readFileSync(mainJsPath, 'utf8');
    assert.ok(bundle.length > 1000, 'main.js bundle should be non-empty');
    assert.equal(/\b(?:innerHTML|outerHTML)\b/.test(bundle), false, 'main.js must not contain innerHTML/outerHTML');
  }
});
