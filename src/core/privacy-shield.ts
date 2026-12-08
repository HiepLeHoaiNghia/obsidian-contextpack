import type {
  BloatAuditEntry,
  BloatAuditReport,
  ParsedNote,
  PrivacyConfig,
  RedactionFinding,
  VaultNote
} from './types';
import { estimateTokens } from './token-estimator';
import { detectBase64Blobs, normalizeTag, normalizeVaultPath } from './wikilink-parser';

export const DEFAULT_PRIVACY_CONFIG: PrivacyConfig = {
  enabled: true,
  excludeTags: ['#private', '#secret', '#confidential'],
  excludeFolders: ['Private', 'Secrets'],
  redactSecrets: true
};

interface SecretRule {
  name: string;
  pattern: RegExp;
}

const SECRET_RULES: SecretRule[] = [
  {
    name: 'PRIVATE_KEY',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g
  },
  {
    name: 'STRIPE_KEY',
    pattern: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g
  },
  {
    name: 'ANTHROPIC_KEY',
    pattern: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g
  },
  {
    name: 'OPENAI_KEY',
    pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b/g
  },
  {
    name: 'AWS_ACCESS_KEY',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g
  },
  {
    name: 'GITHUB_TOKEN',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/g
  },
  {
    name: 'SLACK_TOKEN',
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g
  },
  {
    name: 'JWT_TOKEN',
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g
  }
];

function normalizeFolderPrefix(folder: string): string {
  return normalizeVaultPath(folder).replace(/\/+$/, '').toLowerCase();
}

/**
 * Checks whether a note should be excluded by Privacy Shield based on configured
 * private tags (including nested tags like `#private/journal`) or folder prefixes.
 */
export function isNotePrivate(
  note: ParsedNote,
  config: PrivacyConfig
): { isPrivate: boolean; reason?: string } {
  if (!config || !config.enabled) {
    return { isPrivate: false };
  }

  const normalizedPath = normalizeVaultPath(note.path).toLowerCase();
  for (const folder of config.excludeFolders || []) {
    const prefix = normalizeFolderPrefix(folder);
    if (!prefix) continue;
    if (normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`)) {
      return { isPrivate: true, reason: `folder:${folder}` };
    }
  }

  const excludedTags = (config.excludeTags || [])
    .map((t) => normalizeTag(t))
    .filter(Boolean);

  for (const noteTag of note.tags) {
    const lowerTag = normalizeTag(noteTag);
    for (const blockedTag of excludedTags) {
      if (lowerTag === blockedTag || lowerTag.startsWith(`${blockedTag}/`)) {
        return { isPrivate: true, reason: `tag:${blockedTag}` };
      }
    }
  }

  return { isPrivate: false };
}

export interface RedactionResult {
  text: string;
  findings: RedactionFinding[];
  totalRedactions: number;
}

/**
 * Redacts high-confidence credentials and private keys before copying or exporting context.
 */
export function redactSecrets(text: string): RedactionResult {
  if (!text) {
    return { text: '', findings: [], totalRedactions: 0 };
  }

  let output = text;
  const findings: RedactionFinding[] = [];
  let totalRedactions = 0;

  for (const rule of SECRET_RULES) {
    let count = 0;
    output = output.replace(rule.pattern, () => {
      count += 1;
      return `[REDACTED:${rule.name}]`;
    });
    if (count > 0) {
      findings.push({ rule: rule.name, count });
      totalRedactions += count;
    }
  }

  return {
    text: output,
    findings,
    totalRedactions
  };
}

export function mergeRedactionFindings(lists: RedactionFinding[][]): RedactionFinding[] {
  const byRule = new Map<string, number>();
  for (const list of lists) {
    for (const item of list) {
      byRule.set(item.rule, (byRule.get(item.rule) || 0) + item.count);
    }
  }
  return Array.from(byRule.entries())
    .map(([rule, count]) => ({ rule, count }))
    .sort((a, b) => b.count - a.count || a.rule.localeCompare(b.rule));
}

/**
 * Audits all notes in a vault to surface top token-heavy files and embedded base64 blobs.
 */
export function auditVaultBloat(notes: VaultNote[], topN = 20): BloatAuditReport {
  let totalVaultTokens = 0;
  let totalBase64Blobs = 0;
  let totalBase64Tokens = 0;

  const entries: BloatAuditEntry[] = notes.map((note) => {
    const content = note.content || '';
    const totalTokens = estimateTokens(content);
    const blobs = detectBase64Blobs(content);
    const base64Tokens = blobs.reduce((sum, b) => sum + b.estimatedTokens, 0);

    totalVaultTokens += totalTokens;
    totalBase64Blobs += blobs.length;
    totalBase64Tokens += base64Tokens;

    const flags: string[] = [];
    if (blobs.length > 0) {
      flags.push(`base64:${blobs.length}`);
    }
    if (totalTokens >= 4000) {
      flags.push('heavy:>4k-tokens');
    } else if (totalTokens >= 2000) {
      flags.push('large:>2k-tokens');
    }

    return {
      path: normalizeVaultPath(note.path),
      totalTokens,
      base64BlobCount: blobs.length,
      base64Tokens,
      charCount: content.length,
      flags
    };
  });

  entries.sort(
    (a, b) =>
      b.totalTokens - a.totalTokens ||
      b.base64Tokens - a.base64Tokens ||
      a.path.localeCompare(b.path)
  );

  return {
    totalVaultNotes: notes.length,
    totalVaultTokens,
    totalBase64Blobs,
    totalBase64Tokens,
    topHeavyNotes: entries.slice(0, Math.max(1, topN))
  };
}
