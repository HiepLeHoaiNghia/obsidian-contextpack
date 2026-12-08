/**
 * Fast, deterministic token estimator calibrated to cl100k_base / Claude BPE tokenizers.
 * Zero external dependencies so it runs synchronously in Obsidian (desktop + mobile) and Node.
 */

const CJK_REGEX = /[\u3000-\u303f\u3040-\u309f\u30a0-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/g;

const TOKEN_CHUNK_REGEX =
  /'(?:s|t|re|ve|m|ll|d)\b|[A-Za-z]+(?:-[A-Za-z]+)?|\d{1,3}|[^\sA-Za-z0-9\u3000-\u9fff\uac00-\ud7af]+|\n+|[ \t]+/gi;

const BASE64_LIKELY_REGEX = /^[A-Za-z0-9+/=_-]{24,}$/;

function estimateWordTokens(word: string): number {
  const len = word.length;
  if (len <= 4) return 1;

  // High-entropy base64 or hex strings split into ~1.35-char BPE pieces on average
  if (BASE64_LIKELY_REGEX.test(word) && /[A-Z]/.test(word) && /[a-z]/.test(word) && /\d/.test(word)) {
    return Math.ceil(len * 0.65);
  }

  // Split camelCase / PascalCase / hyphenated identifiers into natural subwords
  const subParts = word
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[-_\s]+/)
    .filter(Boolean);

  if (subParts.length > 1) {
    let total = 0;
    for (const part of subParts) {
      total += part.length <= 6 ? 1 : Math.ceil(part.length / 4.2);
    }
    return total;
  }

  if (len <= 9) return 1;
  if (len <= 14) return 2;
  return Math.ceil(len / 4.5);
}

/**
 * Estimates BPE token count (cl100k / Claude calibrated) for arbitrary Markdown/code text.
 */
export function estimateTokens(text: string): number {
  if (!text || text.trim().length === 0) return 0;

  let tokens = 0;

  // Count CJK characters separately (~1.3 tokens per character in cl100k/Claude)
  const cjkMatches = text.match(CJK_REGEX);
  if (cjkMatches) {
    tokens += Math.ceil(cjkMatches.length * 1.3);
  }

  const withoutCjk = cjkMatches ? text.replace(CJK_REGEX, ' ') : text;
  const chunks = withoutCjk.match(TOKEN_CHUNK_REGEX);
  if (!chunks) return tokens;

  for (const chunk of chunks) {
    if (chunk === ' ') {
      // Single leading spaces merge into following word tokens in BPE
      continue;
    }
    if (/^[ \t]+$/.test(chunk)) {
      // Multi-space indentation (code blocks, nested lists) costs ~1 token per 4 spaces
      tokens += Math.max(1, Math.floor(chunk.length / 4));
      continue;
    }
    if (/^\n+$/.test(chunk)) {
      tokens += Math.ceil(chunk.length / 2);
      continue;
    }
    if (/^\d+$/.test(chunk)) {
      tokens += 1;
      continue;
    }
    if (/^[A-Za-z'-]+$/.test(chunk)) {
      tokens += estimateWordTokens(chunk);
      continue;
    }
    // Punctuation / Markdown symbols
    if (chunk.length <= 2) {
      tokens += 1;
    } else {
      tokens += Math.ceil(chunk.length / 2);
    }
  }

  return Math.max(1, tokens);
}

export function estimateNoteTokens(note: { path: string; content: string }): number {
  return estimateTokens(note.content);
}

export function formatTokenCount(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens));
  if (safe >= 1000) {
    return `${(safe / 1000).toFixed(1)}k`;
  }
  return String(safe);
}

export interface TruncationResult {
  text: string;
  tokens: number;
  truncated: boolean;
}

const TRUNCATION_NOTICE = '\n\n[... truncated to fit token budget ...]';

/**
 * Deterministically truncates Markdown text so that `estimateTokens(result.text) <= maxTokens`.
 * Prefers paragraph and line boundaries to keep output readable for LLMs.
 */
export function truncateToTokenBudget(text: string, maxTokens: number): TruncationResult {
  const budget = Math.max(0, Math.floor(maxTokens));
  if (budget === 0 || !text || text.trim().length === 0) {
    return { text: '', tokens: 0, truncated: Boolean(text && text.trim().length > 0) };
  }

  const currentTokens = estimateTokens(text);
  if (currentTokens <= budget) {
    return { text, tokens: currentTokens, truncated: false };
  }

  const noticeTokens = estimateTokens(TRUNCATION_NOTICE);
  const useNotice = budget > noticeTokens + 8;
  const targetTokens = useNotice ? budget - noticeTokens : budget;

  // Binary search by character index for fast exact boundary convergence
  let lo = 0;
  let hi = text.length;
  let bestIdx = 0;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const slice = text.slice(0, mid).trimEnd();
    const t = estimateTokens(slice);
    if (t <= targetTokens) {
      bestIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  let candidate = text.slice(0, bestIdx).trimEnd();

  // Snap back to a nearby newline or space boundary (within 15% of length) for clean cuts
  const minSnap = Math.floor(candidate.length * 0.85);
  const lastNewline = candidate.lastIndexOf('\n');
  if (lastNewline >= minSnap) {
    candidate = candidate.slice(0, lastNewline).trimEnd();
  } else {
    const lastSpace = candidate.lastIndexOf(' ');
    if (lastSpace >= minSnap) {
      candidate = candidate.slice(0, lastSpace).trimEnd();
    }
  }

  let finalText = useNotice && candidate.length > 0 ? `${candidate}${TRUNCATION_NOTICE}` : candidate;
  let finalTokens = estimateTokens(finalText);

  // Final safety guard if notice + boundary exceeded budget by 1-2 tokens
  while (finalTokens > budget && candidate.length > 0) {
    candidate = candidate.slice(0, Math.max(0, candidate.length - 16)).trimEnd();
    finalText = useNotice && candidate.length > 0 ? `${candidate}${TRUNCATION_NOTICE}` : candidate;
    finalTokens = estimateTokens(finalText);
  }

  if (finalTokens > budget) {
    return { text: '', tokens: 0, truncated: true };
  }

  return {
    text: finalText,
    tokens: finalTokens,
    truncated: true
  };
}
