export interface VaultNote {
  path: string;
  basename: string;
  title?: string;
  content: string;
  mtime?: number;
  size?: number;
}

export interface ParsedLink {
  raw: string;
  target: string;
  heading?: string;
  alias?: string;
  isEmbed: boolean;
}

export interface Base64BlobInfo {
  kind: 'markdown-image' | 'html-img' | 'raw-data-uri';
  length: number;
  estimatedTokens: number;
}

export interface ParsedNote {
  path: string;
  basename: string;
  title: string;
  frontmatter: Record<string, unknown>;
  frontmatterRaw: string;
  frontmatterMalformed: boolean;
  tags: string[];
  body: string;
  links: ParsedLink[];
  base64Blobs: Base64BlobInfo[];
}

export interface PrivacyConfig {
  enabled: boolean;
  excludeTags: string[];
  excludeFolders: string[];
  redactSecrets: boolean;
}

export interface RedactionFinding {
  rule: string;
  count: number;
}

export interface PackOptions {
  seedPath: string;
  additionalSeedPaths?: string[];
  maxHops: number;
  includeBacklinks: boolean;
  tokenBudget?: number;
  stripBase64?: boolean;
  cleanBoilerplate?: boolean;
  includeFrontmatterSummary?: boolean;
  privacy?: PrivacyConfig;
  title?: string;
}

export interface PackedNoteEntry {
  path: string;
  title: string;
  hop: number;
  direction: 'seed' | 'outgoing' | 'backlink';
  score: number;
  rawTokens: number;
  packedTokens: number;
  truncated: boolean;
  redactionCount: number;
  base64Stripped: number;
  content: string;
}

export interface ExcludedBudgetNote {
  path: string;
  hop: number;
  direction: 'outgoing' | 'backlink';
  score: number;
  tokens: number;
}

export interface PackResult {
  markdown: string;
  seedPath: string;
  totalTokens: number;
  rawTotalTokens: number;
  tokensSaved: number;
  tokenBudget: number | null;
  budgetUsedRatio: number | null;
  included: PackedNoteEntry[];
  excludedPrivate: string[];
  excludedBudget: ExcludedBudgetNote[];
  redactions: RedactionFinding[];
  totalRedactions: number;
  totalBase64Stripped: number;
}

export interface ContextProfile {
  id: string;
  name: string;
  seedPaths: string[];
  folders: string[];
  tags: string[];
  tokenBudget: number;
  maxHops: number;
  includeBacklinks: boolean;
  outputPath: string;
}

export interface BloatAuditEntry {
  path: string;
  totalTokens: number;
  base64BlobCount: number;
  base64Tokens: number;
  charCount: number;
  flags: string[];
}

export interface BloatAuditReport {
  totalVaultNotes: number;
  totalVaultTokens: number;
  totalBase64Blobs: number;
  totalBase64Tokens: number;
  topHeavyNotes: BloatAuditEntry[];
}

export interface PolarLicenseRecord {
  key: string;
  activationId: string | null;
  status: string;
  expiresAt: string | null;
  label?: string;
  activatedAt: number;
  lastValidatedAt: number;
}

export interface ContextPackSettings {
  defaultTokenBudget: number;
  includeFrontmatterSummary: boolean;
  stripBase64: boolean;
  showStatusBarTokens: boolean;
  privacy: PrivacyConfig;
  profiles: ContextProfile[];
  licenseRecord: PolarLicenseRecord | null;
}
