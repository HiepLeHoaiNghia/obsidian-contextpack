import type {
  ExcludedBudgetNote,
  PackOptions,
  PackResult,
  PackedNoteEntry,
  ParsedNote,
  RedactionFinding,
  VaultNote
} from './types';
import { estimateTokens, truncateToTokenBudget } from './token-estimator';
import {
  buildVaultLookupIndex,
  cleanBoilerplate,
  formatFrontmatterSummary,
  normalizeVaultPath,
  normalizeWikilinksForAI,
  parseVaultNote,
  resolveNoteLink,
  stripBase64Blobs
} from './wikilink-parser';
import { isNotePrivate, mergeRedactionFindings, redactSecrets } from './privacy-shield';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'are', 'was',
  'were', 'been', 'will', 'would', 'could', 'should', 'into', 'about', 'there',
  'their', 'they', 'them', 'then', 'than', 'what', 'when', 'where', 'which',
  'while', 'your', 'just', 'like', 'more', 'some', 'such', 'only', 'also',
  'very', 'here', 'each', 'other', 'most', 'many', 'make', 'made', 'over',
  'does', 'done', 'being', 'using', 'used', 'note', 'notes', 'true', 'false'
]);

interface GraphNodeMeta {
  note: ParsedNote;
  hop: number;
  direction: 'seed' | 'outgoing' | 'backlink';
  linkHits: number;
}

function tokenizeTerms(text: string): string[] {
  const matches = text.normalize('NFC').toLowerCase().match(/\p{L}[\p{L}\p{N}_-]{1,}/gu);
  if (!matches) return [];
  const terms: string[] = [];
  for (const word of matches) {
    if (!STOP_WORDS.has(word)) {
      terms.push(word);
    }
  }
  return terms;
}

function buildTermFrequency(terms: string[]): Map<string, number> {
  const tf = new Map<string, number>();
  if (terms.length === 0) return tf;
  for (const term of terms) {
    tf.set(term, (tf.get(term) || 0) + 1);
  }
  const len = terms.length;
  for (const [term, count] of tf.entries()) {
    tf.set(term, count / len);
  }
  return tf;
}

function computeCosineSimilarity(
  vecA: Map<string, number>,
  vecB: Map<string, number>,
  idf: Map<string, number>
): number {
  if (vecA.size === 0 || vecB.size === 0) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (const [term, tfA] of vecA.entries()) {
    const wA = tfA * (idf.get(term) ?? 1);
    normA += wA * wA;
    const tfB = vecB.get(term);
    if (tfB !== undefined) {
      const wB = tfB * (idf.get(term) ?? 1);
      dot += wA * wB;
    }
  }

  for (const [term, tfB] of vecB.entries()) {
    const wB = tfB * (idf.get(term) ?? 1);
    normB += wB * wB;
  }

  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function prepareNoteBody(
  note: ParsedNote,
  options: {
    stripBase64: boolean;
    cleanBoilerplate: boolean;
    includeFrontmatterSummary: boolean;
    redactSecrets: boolean;
  }
): {
  body: string;
  base64Stripped: number;
  redactions: RedactionFinding[];
  totalRedactions: number;
} {
  let text = note.body;
  let base64Stripped = 0;

  if (options.stripBase64) {
    const stripped = stripBase64Blobs(text);
    text = stripped.text;
    base64Stripped = stripped.strippedCount;
  }

  if (options.cleanBoilerplate) {
    text = cleanBoilerplate(text);
  }

  text = normalizeWikilinksForAI(text);

  let fmSummary = options.includeFrontmatterSummary
    ? formatFrontmatterSummary(note.frontmatter)
    : '';

  const redactionLists: RedactionFinding[][] = [];
  let totalRedactions = 0;

  if (options.redactSecrets) {
    const bodyRedacted = redactSecrets(text);
    text = bodyRedacted.text;
    redactionLists.push(bodyRedacted.findings);
    totalRedactions += bodyRedacted.totalRedactions;

    if (fmSummary) {
      const fmRedacted = redactSecrets(fmSummary);
      fmSummary = fmRedacted.text;
      redactionLists.push(fmRedacted.findings);
      totalRedactions += fmRedacted.totalRedactions;
    }
  }

  const combined = fmSummary ? `${fmSummary}\n\n${text}`.trim() : text.trim();

  return {
    body: combined,
    base64Stripped,
    redactions: mergeRedactionFindings(redactionLists),
    totalRedactions
  };
}

function renderNoteSection(entry: PackedNoteEntry): string {
  const roleLabel =
    entry.direction === 'seed'
      ? 'Seed'
      : entry.direction === 'backlink'
        ? `Hop ${entry.hop} · Backlink`
        : `Hop ${entry.hop} · Linked`;
  return `## ${entry.path} (${roleLabel})\n\n${entry.content}`;
}

function renderContextDocument(
  title: string,
  entries: PackedNoteEntry[],
  compact = false
): string {
  if (entries.length === 0) return '';
  if (compact) {
    return entries.map((e) => renderNoteSection(e)).join('\n\n---\n\n');
  }
  const header = `# ContextPack: ${title}\n\n> Included notes: ${entries.length}`;
  const sections = entries.map((e) => renderNoteSection(e)).join('\n\n---\n\n');
  return `${header}\n\n${sections}`.trim();
}

/**
 * Traverses the vault graph (outgoing wikilinks + optional incoming backlinks),
 * scores candidates by hop distance + TF-IDF overlap, enforces privacy & redaction,
 * and packs context strictly within `tokenBudget` when specified.
 */
export function packContextGraph(notes: VaultNote[], options: PackOptions): PackResult {
  const seedPathNorm = normalizeVaultPath(options.seedPath || '');
  const emptyResult: PackResult = {
    markdown: '',
    seedPath: seedPathNorm,
    totalTokens: 0,
    rawTotalTokens: 0,
    tokensSaved: 0,
    tokenBudget: typeof options.tokenBudget === 'number' ? options.tokenBudget : null,
    budgetUsedRatio: null,
    included: [],
    excludedPrivate: [],
    excludedBudget: [],
    redactions: [],
    totalRedactions: 0,
    totalBase64Stripped: 0
  };

  if (!notes || notes.length === 0) {
    return emptyResult;
  }

  // Parse all notes once and build lookup index
  const parsedNotes = notes.map((n) => parseVaultNote(n));
  const rawContentByPath = new Map<string, string>();
  for (const n of notes) {
    rawContentByPath.set(normalizeVaultPath(n.path), n.content || '');
  }
  const index = buildVaultLookupIndex(parsedNotes);

  // Resolve seed note(s)
  const requestedSeeds = [
    seedPathNorm,
    ...(options.additionalSeedPaths || []).map((p) => normalizeVaultPath(p))
  ].filter(Boolean);

  const seedNotes: ParsedNote[] = [];
  const seenSeedPaths = new Set<string>();
  for (const req of requestedSeeds) {
    const resolved = resolveNoteLink(req, index);
    if (resolved && !seenSeedPaths.has(resolved.path)) {
      seenSeedPaths.add(resolved.path);
      seedNotes.push(resolved);
    }
  }

  if (seedNotes.length === 0) {
    return emptyResult;
  }

  // Build outgoing & incoming adjacency lists across vault
  const outgoingMap = new Map<string, Set<string>>();
  const backlinksMap = new Map<string, Set<string>>();

  for (const note of parsedNotes) {
    const outSet = new Set<string>();
    for (const link of note.links) {
      if (!link.target) continue;
      const targetNote = resolveNoteLink(link.target, index);
      if (!targetNote || targetNote.path === note.path) continue;
      outSet.add(targetNote.path);

      const inSet = backlinksMap.get(targetNote.path) || new Set<string>();
      inSet.add(note.path);
      backlinksMap.set(targetNote.path, inSet);
    }
    outgoingMap.set(note.path, outSet);
  }

  // Cycle-safe BFS traversal up to maxHops
  const maxHops = Math.max(0, Math.floor(options.maxHops));
  const visited = new Map<string, GraphNodeMeta>();
  const queue: Array<{ path: string; hop: number }> = [];

  for (const seed of seedNotes) {
    visited.set(seed.path, {
      note: seed,
      hop: 0,
      direction: 'seed',
      linkHits: 1
    });
    queue.push({ path: seed.path, hop: 0 });
  }

  let head = 0;
  while (head < queue.length) {
    const current = queue[head++];
    if (current.hop >= maxHops) continue;

    const nextHop = current.hop + 1;
    const outNeighbors = outgoingMap.get(current.path) || new Set<string>();
    for (const targetPath of outNeighbors) {
      const existing = visited.get(targetPath);
      if (existing) {
        existing.linkHits += 1;
        continue;
      }
      const targetNote = index.byExactPath.get(targetPath);
      if (!targetNote) continue;
      visited.set(targetPath, {
        note: targetNote,
        hop: nextHop,
        direction: 'outgoing',
        linkHits: 1
      });
      queue.push({ path: targetPath, hop: nextHop });
    }

    if (options.includeBacklinks) {
      const inNeighbors = backlinksMap.get(current.path) || new Set<string>();
      for (const sourcePath of inNeighbors) {
        const existing = visited.get(sourcePath);
        if (existing) {
          existing.linkHits += 1;
          continue;
        }
        const sourceNote = index.byExactPath.get(sourcePath);
        if (!sourceNote) continue;
        visited.set(sourcePath, {
          note: sourceNote,
          hop: nextHop,
          direction: 'backlink',
          linkHits: 1
        });
        queue.push({ path: sourcePath, hop: nextHop });
      }
    }
  }

  // Filter private notes via Privacy Shield
  const privacy = options.privacy;
  const excludedPrivate: string[] = [];
  const allowedNodes: GraphNodeMeta[] = [];

  for (const meta of visited.values()) {
    if (privacy && privacy.enabled) {
      const check = isNotePrivate(meta.note, privacy);
      if (check.isPrivate) {
        excludedPrivate.push(meta.note.path);
        continue;
      }
    }
    allowedNodes.push(meta);
  }

  if (allowedNodes.length === 0) {
    return {
      ...emptyResult,
      excludedPrivate: excludedPrivate.sort()
    };
  }

  // Compute local TF-IDF vectors over allowed subgraph (plus seed terms)
  const docTermFreqs = new Map<string, Map<string, number>>();
  const docFreq = new Map<string, number>();

  for (const meta of allowedNodes) {
    const terms = tokenizeTerms(`${meta.note.title} ${meta.note.tags.join(' ')} ${meta.note.body}`);
    const tf = buildTermFrequency(terms);
    docTermFreqs.set(meta.note.path, tf);
    for (const term of tf.keys()) {
      docFreq.set(term, (docFreq.get(term) || 0) + 1);
    }
  }

  const totalDocs = allowedNodes.length;
  const idf = new Map<string, number>();
  for (const [term, df] of docFreq.entries()) {
    idf.set(term, Math.log((totalDocs + 1) / (df + 1)) + 1);
  }

  // Combine seed terms into a single seed query vector
  const seedTerms: string[] = [];
  for (const meta of allowedNodes) {
    if (meta.direction === 'seed') {
      seedTerms.push(...tokenizeTerms(`${meta.note.title} ${meta.note.tags.join(' ')} ${meta.note.body}`));
    }
  }
  const seedTf = buildTermFrequency(seedTerms);

  const stripBase64Flag = options.stripBase64 !== false;
  const cleanBoilerplateFlag = options.cleanBoilerplate !== false;
  const includeFmFlag = options.includeFrontmatterSummary !== false;
  const redactFlag = Boolean(privacy && privacy.enabled && privacy.redactSecrets);

  interface PreparedCandidate {
    meta: GraphNodeMeta;
    score: number;
    rawTokens: number;
    cleanedBody: string;
    cleanedTokens: number;
    base64Stripped: number;
    redactions: RedactionFinding[];
    totalRedactions: number;
  }

  let rawTotalTokens = 0;
  const candidates: PreparedCandidate[] = [];

  for (const meta of allowedNodes) {
    const rawContent = rawContentByPath.get(meta.note.path) || '';
    const rawTokens = estimateTokens(rawContent);
    rawTotalTokens += rawTokens;

    const prepared = prepareNoteBody(meta.note, {
      stripBase64: stripBase64Flag,
      cleanBoilerplate: cleanBoilerplateFlag,
      includeFrontmatterSummary: includeFmFlag,
      redactSecrets: redactFlag
    });

    let score: number;
    if (meta.direction === 'seed') {
      score = 1000;
    } else {
      const noteTf = docTermFreqs.get(meta.note.path) || new Map<string, number>();
      const sim = computeCosineSimilarity(seedTf, noteTf, idf);
      const baseWeight =
        meta.hop === 1
          ? meta.direction === 'outgoing'
            ? 1.0
            : 0.85
          : 0.45 / Math.max(1, meta.hop - 1);
      const densityBonus = 0.06 * Math.min(meta.linkHits - 1, 4);
      score = Number((baseWeight * (1 + 2.5 * sim) + densityBonus).toFixed(4));
    }

    candidates.push({
      meta,
      score,
      rawTokens,
      cleanedBody: prepared.body,
      cleanedTokens: estimateTokens(prepared.body),
      base64Stripped: prepared.base64Stripped,
      redactions: prepared.redactions,
      totalRedactions: prepared.totalRedactions
    });
  }

  // Deterministic ranking: seeds first, then highest score, lower hop, lexicographical path
  candidates.sort((a, b) => {
    if (a.meta.direction === 'seed' && b.meta.direction !== 'seed') return -1;
    if (b.meta.direction === 'seed' && a.meta.direction !== 'seed') return 1;
    if (b.score !== a.score) return b.score - a.score;
    if (a.meta.hop !== b.meta.hop) return a.meta.hop - b.meta.hop;
    return a.meta.note.path.localeCompare(b.meta.note.path);
  });

  const docTitle = options.title || seedNotes[0].title || seedNotes[0].basename;
  const budget =
    typeof options.tokenBudget === 'number' && options.tokenBudget > 0
      ? Math.floor(options.tokenBudget)
      : null;

  const included: PackedNoteEntry[] = [];
  const excludedBudget: ExcludedBudgetNote[] = [];
  const allRedactionLists: RedactionFinding[][] = [];
  let totalBase64Stripped = 0;

  if (budget === null) {
    for (const c of candidates) {
      included.push({
        path: c.meta.note.path,
        title: c.meta.note.title,
        hop: c.meta.hop,
        direction: c.meta.direction,
        score: c.score,
        rawTokens: c.rawTokens,
        packedTokens: c.cleanedTokens,
        truncated: false,
        redactionCount: c.totalRedactions,
        base64Stripped: c.base64Stripped,
        content: c.cleanedBody
      });
      if (c.redactions.length > 0) allRedactionLists.push(c.redactions);
      totalBase64Stripped += c.base64Stripped;
    }
  } else {
    // Reserve header overhead so the rendered document strictly respects `budget`
    const headerEstimate = estimateTokens(`# ContextPack: ${docTitle}\n\n> Included notes: 99\n\n`);
    let remaining = Math.max(0, budget - headerEstimate);
    const useCompactWrapper = budget < headerEstimate + 30;
    if (useCompactWrapper) {
      remaining = budget;
    }

    for (const c of candidates) {
      const sectionHeadingOverhead =
        estimateTokens(`## ${c.meta.note.path} (Hop 1 · Backlink)\n\n\n---\n\n`) + 2;

      if (c.cleanedTokens + sectionHeadingOverhead <= remaining) {
        included.push({
          path: c.meta.note.path,
          title: c.meta.note.title,
          hop: c.meta.hop,
          direction: c.meta.direction,
          score: c.score,
          rawTokens: c.rawTokens,
          packedTokens: c.cleanedTokens,
          truncated: false,
          redactionCount: c.totalRedactions,
          base64Stripped: c.base64Stripped,
          content: c.cleanedBody
        });
        remaining = Math.max(0, remaining - (c.cleanedTokens + sectionHeadingOverhead));
        if (c.redactions.length > 0) allRedactionLists.push(c.redactions);
        totalBase64Stripped += c.base64Stripped;
        continue;
      }

      // If this is a seed note OR a high-value hop-1 note and there is meaningful budget left, truncate cleanly
      const availableForBody = remaining - sectionHeadingOverhead;
      const minPartialBodyTokens = c.meta.direction === 'seed' ? 12 : 80;
      if (availableForBody >= minPartialBodyTokens) {
        const truncated = truncateToTokenBudget(c.cleanedBody, availableForBody);
        if (truncated.text.length > 0) {
          included.push({
            path: c.meta.note.path,
            title: c.meta.note.title,
            hop: c.meta.hop,
            direction: c.meta.direction,
            score: c.score,
            rawTokens: c.rawTokens,
            packedTokens: truncated.tokens,
            truncated: true,
            redactionCount: c.totalRedactions,
            base64Stripped: c.base64Stripped,
            content: truncated.text
          });
          remaining = Math.max(0, remaining - (truncated.tokens + sectionHeadingOverhead));
          if (c.redactions.length > 0) allRedactionLists.push(c.redactions);
          totalBase64Stripped += c.base64Stripped;
          continue;
        }
      }

      if (c.meta.direction !== 'seed') {
        excludedBudget.push({
          path: c.meta.note.path,
          hop: c.meta.hop,
          direction: c.meta.direction,
          score: c.score,
          tokens: c.cleanedTokens
        });
      }
    }
  }

  let markdown = renderContextDocument(docTitle, included, false);
  let totalTokens = estimateTokens(markdown);

  // Strict budget invariant enforcement: guarantee `totalTokens <= budget` under all edge cases
  if (budget !== null && totalTokens > budget) {
    // First try compact wrapper without document banner
    markdown = renderContextDocument(docTitle, included, true);
    totalTokens = estimateTokens(markdown);

    // Drop lowest-ranked non-seed notes if still over budget
    while (totalTokens > budget && included.length > 1 && included[included.length - 1].direction !== 'seed') {
      const dropped = included.pop()!;
      excludedBudget.unshift({
        path: dropped.path,
        hop: dropped.hop,
        direction: dropped.direction as 'outgoing' | 'backlink',
        score: dropped.score,
        tokens: dropped.packedTokens
      });
      markdown = renderContextDocument(docTitle, included, true);
      totalTokens = estimateTokens(markdown);
    }

    // Final safety truncation on the rendered markdown if even the seed alone exceeded tiny budget
    if (totalTokens > budget) {
      const clamped = truncateToTokenBudget(markdown, budget);
      markdown = clamped.text;
      totalTokens = clamped.tokens;
      if (included.length === 1) {
        included[0].truncated = true;
        included[0].packedTokens = totalTokens;
      }
    }
  }

  const mergedRedactions = mergeRedactionFindings(allRedactionLists);
  const totalRedactions = mergedRedactions.reduce((sum, r) => sum + r.count, 0);
  const tokensSaved = Math.max(0, rawTotalTokens - totalTokens);

  return {
    markdown,
    seedPath: seedNotes[0].path,
    totalTokens,
    rawTotalTokens,
    tokensSaved,
    tokenBudget: budget,
    budgetUsedRatio: budget ? Number((totalTokens / budget).toFixed(4)) : null,
    included,
    excludedPrivate: excludedPrivate.sort(),
    excludedBudget,
    redactions: mergedRedactions,
    totalRedactions,
    totalBase64Stripped
  };
}
