import type { Base64BlobInfo, ParsedLink, ParsedNote, VaultNote } from './types';
import { estimateTokens } from './token-estimator';

export interface FrontmatterParseResult {
  frontmatter: Record<string, unknown>;
  frontmatterRaw: string;
  body: string;
  malformed: boolean;
}

const FENCED_CODE_REGEX = /(^|\n)(```|~~~)[\s\S]*?(?:\n\2[ \t]*(?=\n|$)|$)/g;
const INLINE_CODE_REGEX = /`[^`\n]+`/g;

/**
 * Replaces fenced and inline code spans with equal-length spaces so regex parsers
 * do not treat code examples as live wikilinks, tags, or HTML comments.
 */
function maskCodeBlocks(markdown: string): string {
  return markdown
    .replace(FENCED_CODE_REGEX, (match) => match.replace(/[^\n]/g, ' '))
    .replace(INLINE_CODE_REGEX, (match) => ' '.repeat(match.length));
}

function unquoteScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseScalarValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === '') return '';
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null' || trimmed === '~') return null;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return inner
      .split(',')
      .map((item) => unquoteScalar(item))
      .filter((item) => item.length > 0);
  }
  return unquoteScalar(trimmed);
}

/**
 * Safely parses YAML frontmatter without throwing on malformed or partial YAML.
 */
export function parseFrontmatter(content: string): FrontmatterParseResult {
  const normalized = content.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n') && normalized !== '---') {
    return {
      frontmatter: {},
      frontmatterRaw: '',
      body: normalized,
      malformed: false
    };
  }

  const closeMatch = normalized.slice(4).match(/^---\s*(?:\n|$)/m);
  if (!closeMatch || closeMatch.index === undefined) {
    // Unclosed frontmatter fence: recover body safely without throwing
    return {
      frontmatter: {},
      frontmatterRaw: '',
      body: normalized.slice(4),
      malformed: true
    };
  }

  const rawBlock = normalized.slice(4, 4 + closeMatch.index);
  const body = normalized.slice(4 + closeMatch.index + closeMatch[0].length);
  const frontmatter: Record<string, unknown> = {};
  let malformed = false;

  const lines = rawBlock.split('\n');
  let activeListKey: string | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    // YAML list item under current key
    const listMatch = rawLine.match(/^\s*-\s+(.*)$/);
    if (listMatch) {
      if (activeListKey) {
        const existing = frontmatter[activeListKey];
        const list = Array.isArray(existing) ? existing : [];
        list.push(parseScalarValue(listMatch[1]));
        frontmatter[activeListKey] = list;
      } else {
        malformed = true;
      }
      continue;
    }

    // Key: value line
    const kvMatch = rawLine.match(/^([A-Za-z0-9_.-]+)\s*:(.*)$/);
    if (!kvMatch) {
      malformed = true;
      activeListKey = null;
      continue;
    }

    const key = kvMatch[1].trim();
    const rest = kvMatch[2].trim();

    // Detect unbalanced inline bracket or quote as malformed
    if (
      (rest.startsWith('[') && !rest.endsWith(']')) ||
      (rest.startsWith('"') && rest.length > 1 && !rest.endsWith('"')) ||
      (rest.startsWith("'") && rest.length > 1 && !rest.endsWith("'"))
    ) {
      malformed = true;
      activeListKey = null;
      continue;
    }

    if (rest === '') {
      frontmatter[key] = [];
      activeListKey = key;
    } else {
      frontmatter[key] = parseScalarValue(rest);
      activeListKey = null;
    }
  }

  return {
    frontmatter,
    frontmatterRaw: rawBlock.trim(),
    body,
    malformed
  };
}

export function normalizeTag(rawTag: string): string {
  const cleaned = rawTag.trim().replace(/^#+/, '').toLowerCase();
  return cleaned ? `#${cleaned}` : '';
}

export function extractTags(body: string, frontmatter: Record<string, unknown>): string[] {
  const tags = new Set<string>();

  const fmTagSources = [frontmatter.tags, frontmatter.tag];
  for (const source of fmTagSources) {
    if (typeof source === 'string') {
      for (const part of source.split(/[\s,]+/)) {
        const norm = normalizeTag(part);
        if (norm) tags.add(norm);
      }
    } else if (Array.isArray(source)) {
      for (const item of source) {
        if (typeof item === 'string') {
          const norm = normalizeTag(item);
          if (norm) tags.add(norm);
        }
      }
    }
  }

  const masked = maskCodeBlocks(body);
  // Match #tag preceded by start-of-line or whitespace (avoids URL anchors and headings)
  const tagRegex = /(?:^|[\s(])(#[A-Za-z][A-Za-z0-9/_-]*)/g;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(masked)) !== null) {
    const norm = normalizeTag(match[1]);
    if (norm) tags.add(norm);
  }

  return Array.from(tags).sort();
}

/**
 * Extracts all Obsidian wikilinks and embeds:
 *   [[Note]], [[Note|Alias]], [[Note#Heading]], [[Note#Heading|Alias]], ![[Embed]]
 * Skips links inside code blocks and inline code.
 */
export function extractWikilinks(markdown: string): ParsedLink[] {
  const masked = maskCodeBlocks(markdown);
  const links: ParsedLink[] = [];
  const regex = /(!)?\[\[([^\[\]\n]+?)\]\]/g;

  let match: RegExpExecArray | null;
  while ((match = regex.exec(masked)) !== null) {
    const isEmbed = Boolean(match[1]);
    const inner = match[2].trim();
    if (!inner) continue;

    // Extract original raw slice from unmasked markdown at identical offset
    const raw = markdown.slice(match.index, match.index + match[0].length);

    let targetPart = inner;
    let alias: string | undefined;

    const pipeIndex = inner.indexOf('|');
    if (pipeIndex !== -1) {
      targetPart = inner.slice(0, pipeIndex).trim();
      const rawAlias = inner.slice(pipeIndex + 1).trim();
      if (rawAlias) alias = rawAlias;
    }

    let target = targetPart;
    let heading: string | undefined;

    const hashIndex = targetPart.indexOf('#');
    if (hashIndex !== -1) {
      target = targetPart.slice(0, hashIndex).trim();
      const rawHeading = targetPart.slice(hashIndex + 1).trim();
      if (rawHeading) heading = rawHeading;
    }

    links.push({
      raw,
      target,
      heading,
      alias,
      isEmbed
    });
  }

  return links;
}

const MD_BASE64_IMAGE_REGEX = /!\[[^\]]*\]\(data:[^;)]+;base64,[A-Za-z0-9+/=\s]{32,}\)/gi;
const HTML_BASE64_IMG_REGEX = /<img\b[^>]*\bsrc=["']data:[^;"']+;base64,[A-Za-z0-9+/=\s]{32,}["'][^>]*>/gi;
const RAW_BASE64_URI_REGEX = /data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{64,}/gi;

export function detectBase64Blobs(markdown: string): Base64BlobInfo[] {
  const blobs: Base64BlobInfo[] = [];
  let remaining = markdown;

  remaining = remaining.replace(MD_BASE64_IMAGE_REGEX, (match) => {
    blobs.push({
      kind: 'markdown-image',
      length: match.length,
      estimatedTokens: estimateTokens(match)
    });
    return ' ';
  });

  remaining = remaining.replace(HTML_BASE64_IMG_REGEX, (match) => {
    blobs.push({
      kind: 'html-img',
      length: match.length,
      estimatedTokens: estimateTokens(match)
    });
    return ' ';
  });

  remaining.replace(RAW_BASE64_URI_REGEX, (match) => {
    blobs.push({
      kind: 'raw-data-uri',
      length: match.length,
      estimatedTokens: estimateTokens(match)
    });
    return ' ';
  });

  return blobs;
}

export function stripBase64Blobs(markdown: string): { text: string; strippedCount: number } {
  let strippedCount = 0;

  let text = markdown.replace(MD_BASE64_IMAGE_REGEX, () => {
    strippedCount += 1;
    return '[embedded-image-omitted]';
  });

  text = text.replace(HTML_BASE64_IMG_REGEX, () => {
    strippedCount += 1;
    return '[embedded-image-omitted]';
  });

  text = text.replace(RAW_BASE64_URI_REGEX, () => {
    strippedCount += 1;
    return '[embedded-data-omitted]';
  });

  return { text, strippedCount };
}

/**
 * Strips noisy boilerplate (Obsidian comments, HTML comments, trailing spaces, excessive blank lines)
 * while preserving fenced code blocks verbatim.
 */
export function cleanBoilerplate(markdown: string): string {
  const codeBlocks: string[] = [];
  const placeholderPrefix = '__CONTEXTPACK_CODE_BLOCK_';

  let text = markdown.replace(/\r\n/g, '\n');

  // Protect fenced code blocks from boilerplate cleanup
  text = text.replace(FENCED_CODE_REGEX, (match) => {
    const idx = codeBlocks.length;
    codeBlocks.push(match);
    return `${placeholderPrefix}${idx}__`;
  });

  // Remove Obsidian comments %%...%% and HTML comments <!--...-->
  text = text.replace(/%%[\s\S]*?%%/g, '');
  text = text.replace(/<!--[\s\S]*?-->/g, '');

  // Strip trailing whitespace per line and collapse runs of 3+ blank lines
  text = text
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Restore fenced code blocks
  text = text.replace(/__CONTEXTPACK_CODE_BLOCK_(\d+)__/g, (_m, idxStr) => {
    const idx = Number(idxStr);
    return codeBlocks[idx] ?? '';
  });

  return text;
}

/**
 * Renders clean wikilink references into readable plain Markdown labels while preserving target info.
 * Example: [[Architecture#Caching|Cache Layer]] -> Cache Layer (ref: Architecture#Caching)
 */
export function normalizeWikilinksForAI(markdown: string): string {
  const codeBlocks: string[] = [];
  const placeholderPrefix = '__CP_CODE_';

  let text = markdown.replace(FENCED_CODE_REGEX, (match) => {
    const idx = codeBlocks.length;
    codeBlocks.push(match);
    return `${placeholderPrefix}${idx}__`;
  });

  text = text.replace(/(!)?\[\[([^\[\]\n]+?)\]\]/g, (_full, embed, inner: string) => {
    const trimmed = inner.trim();
    const pipeIdx = trimmed.indexOf('|');
    const targetPart = pipeIdx !== -1 ? trimmed.slice(0, pipeIdx).trim() : trimmed;
    const alias = pipeIdx !== -1 ? trimmed.slice(pipeIdx + 1).trim() : '';

    const prefix = embed ? 'Embed: ' : '';
    if (alias && targetPart && alias !== targetPart) {
      return `${prefix}${alias} (${targetPart})`;
    }
    return `${prefix}${targetPart || alias}`;
  });

  return text.replace(/__CP_CODE_(\d+)__/g, (_m, idxStr) => codeBlocks[Number(idxStr)] ?? '');
}

/**
 * Formats a compact metadata summary line from parsed YAML frontmatter.
 */
export function formatFrontmatterSummary(frontmatter: Record<string, unknown>): string {
  const entries: string[] = [];
  for (const [key, value] of Object.entries(frontmatter)) {
    if (value === null || value === undefined || value === '') continue;
    if (Array.isArray(value)) {
      const cleaned = value
        .map((v) => String(v).trim())
        .filter(Boolean);
      if (cleaned.length === 0) continue;
      entries.push(`${key}: ${cleaned.join(', ')}`);
    } else {
      const strVal = String(value).trim();
      if (!strVal) continue;
      entries.push(`${key}: ${strVal}`);
    }
  }
  if (entries.length === 0) return '';
  return `> Metadata: ${entries.join(' | ')}`;
}

export function normalizeVaultPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+/, '').trim();
}

export function getBasenameFromPath(path: string): string {
  const norm = normalizeVaultPath(path);
  const lastSlash = norm.lastIndexOf('/');
  const filename = lastSlash >= 0 ? norm.slice(lastSlash + 1) : norm;
  return filename.replace(/\.md$/i, '');
}

export interface VaultLookupIndex {
  byExactPath: Map<string, ParsedNote>;
  byLowerPath: Map<string, ParsedNote>;
  byLowerBasename: Map<string, ParsedNote[]>;
}

export function buildVaultLookupIndex(notes: ParsedNote[]): VaultLookupIndex {
  const byExactPath = new Map<string, ParsedNote>();
  const byLowerPath = new Map<string, ParsedNote>();
  const byLowerBasename = new Map<string, ParsedNote[]>();

  for (const note of notes) {
    const normPath = normalizeVaultPath(note.path);
    byExactPath.set(normPath, note);
    byLowerPath.set(normPath.toLowerCase(), note);

    const lowerBase = note.basename.toLowerCase();
    const list = byLowerBasename.get(lowerBase) || [];
    list.push(note);
    byLowerBasename.set(lowerBase, list);
  }

  for (const list of byLowerBasename.values()) {
    list.sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path));
  }

  return { byExactPath, byLowerPath, byLowerBasename };
}

/**
 * Resolves an Obsidian wikilink target (with or without folder prefix or `.md` suffix)
 * to a parsed vault note.
 */
export function resolveNoteLink(target: string, index: VaultLookupIndex): ParsedNote | null {
  const cleaned = normalizeVaultPath(target).replace(/^\.\//, '');
  if (!cleaned) return null;

  const candidates = cleaned.toLowerCase().endsWith('.md')
    ? [cleaned]
    : [`${cleaned}.md`, cleaned];

  for (const candidate of candidates) {
    const exact = index.byExactPath.get(candidate);
    if (exact) return exact;
    const lower = index.byLowerPath.get(candidate.toLowerCase());
    if (lower) return lower;
  }

  // Fallback to basename lookup when target has no folder or partial folder suffix
  const baseKey = getBasenameFromPath(cleaned).toLowerCase();
  const baseMatches = index.byLowerBasename.get(baseKey);
  if (!baseMatches || baseMatches.length === 0) return null;

  if (cleaned.includes('/')) {
    const lowerTargetWithMd = cleaned.toLowerCase().endsWith('.md')
      ? cleaned.toLowerCase()
      : `${cleaned.toLowerCase()}.md`;
    const suffixMatch = baseMatches.find((n) =>
      normalizeVaultPath(n.path).toLowerCase().endsWith(`/${lowerTargetWithMd}`)
    );
    if (suffixMatch) return suffixMatch;
  }

  return baseMatches[0];
}

export function parseVaultNote(note: VaultNote): ParsedNote {
  const normPath = normalizeVaultPath(note.path);
  const basename = note.basename || getBasenameFromPath(normPath);
  const fmResult = parseFrontmatter(note.content || '');
  const title =
    (typeof fmResult.frontmatter.title === 'string' && fmResult.frontmatter.title.trim()) ||
    note.title ||
    basename;
  const tags = extractTags(fmResult.body, fmResult.frontmatter);
  const links = extractWikilinks(fmResult.body);
  const base64Blobs = detectBase64Blobs(fmResult.body);

  return {
    path: normPath,
    basename,
    title,
    frontmatter: fmResult.frontmatter,
    frontmatterRaw: fmResult.frontmatterRaw,
    frontmatterMalformed: fmResult.malformed,
    tags,
    body: fmResult.body,
    links,
    base64Blobs
  };
}
