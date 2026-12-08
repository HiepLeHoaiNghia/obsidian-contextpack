/**
 * Zero-dependency Polar.sh Customer Portal License Key client for ContextPack for Obsidian.
 *
 * Uses ONLY public Customer Portal endpoints (never embeds any admin access token):
 *   POST /v1/customer-portal/license-keys/activate
 *   POST /v1/customer-portal/license-keys/validate
 *   POST /v1/customer-portal/license-keys/deactivate
 *
 * Includes a 7-day offline grace window anchored to `lastValidatedAt` and explicit error codes.
 */

import type { PolarLicenseRecord } from './types';

export const POLAR_CONFIG = Object.freeze({
  organizationId: 'ff7676fe-8935-4c58-9bba-6f2f7f9db307',
  apiBaseUrl: 'https://api.polar.sh/v1/customer-portal/license-keys',
  checkoutUrl: 'https://buy.polar.sh/polar_cl_NJLl1USf2iuHngrKuc7MOSbRRT2tMJi1iKWss4IvAHf',
  storageKey: 'contextpack_polar_license',
  offlineGraceMs: 7 * 24 * 60 * 60 * 1000,
  defaultLabel: 'ContextPack for Obsidian'
});

export const POLAR_ERROR_CODES = Object.freeze({
  INVALID_KEY: 'INVALID_KEY',
  EXPIRED_OR_REVOKED: 'EXPIRED_OR_REVOKED',
  ACTIVATION_LIMIT_REACHED: 'ACTIVATION_LIMIT_REACHED',
  OFFLINE_GRACE_EXPIRED: 'OFFLINE_GRACE_EXPIRED',
  NETWORK_ERROR: 'NETWORK_ERROR'
});

export type PolarErrorCode = (typeof POLAR_ERROR_CODES)[keyof typeof POLAR_ERROR_CODES];

const DEFAULT_ERROR_MESSAGES: Record<PolarErrorCode, string> = {
  [POLAR_ERROR_CODES.INVALID_KEY]:
    'License key is invalid or was not found. Double-check the key and try again.',
  [POLAR_ERROR_CODES.EXPIRED_OR_REVOKED]:
    'This license key has expired or been revoked. Pro features have been locked.',
  [POLAR_ERROR_CODES.ACTIVATION_LIMIT_REACHED]:
    'Activation limit reached for this license key. Deactivate an unused device or manage seats in your Polar Customer Portal.',
  [POLAR_ERROR_CODES.OFFLINE_GRACE_EXPIRED]:
    'Offline grace period (7 days) has expired. Connect to the internet and re-validate your license to continue using Pro features.',
  [POLAR_ERROR_CODES.NETWORK_ERROR]:
    'Unable to reach the Polar license server. Check your internet connection and try again.'
};

export interface PolarErrorMeta {
  httpStatus?: number | null;
  retryable?: boolean;
  details?: unknown;
}

export class PolarLicenseError extends Error {
  readonly code: PolarErrorCode;
  readonly httpStatus: number | null;
  readonly retryable: boolean;
  readonly details: unknown;

  constructor(code: string, message?: string, meta: PolarErrorMeta = {}) {
    const validCodes = Object.values(POLAR_ERROR_CODES) as string[];
    const resolvedCode = (
      validCodes.includes(code) ? code : POLAR_ERROR_CODES.NETWORK_ERROR
    ) as PolarErrorCode;
    super(message || DEFAULT_ERROR_MESSAGES[resolvedCode]);
    this.name = 'PolarLicenseError';
    this.code = resolvedCode;
    this.httpStatus = meta.httpStatus ?? null;
    this.retryable = Boolean(meta.retryable);
    this.details = meta.details ?? null;
  }
}

export interface LicenseStorageAdapter {
  get(key: string): Promise<PolarLicenseRecord | null>;
  set(key: string, value: PolarLicenseRecord): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface FetchLikeResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string }
) => Promise<FetchLikeResponse>;

export interface PolarActionResult {
  ok: boolean;
  active: boolean;
  offlineGrace: boolean;
  graceRemainingMs?: number;
  license: PolarLicenseRecord | null;
  error: PolarLicenseError | null;
}

export interface PolarProStatus {
  active: boolean;
  offlineGrace: boolean;
  graceRemainingMs: number;
  reason: PolarErrorCode | null;
  error?: PolarLicenseError | null;
  maskedKey: string;
  license: PolarLicenseRecord | null;
  checkoutUrl: string;
}

export interface PolarClientOptions {
  organizationId?: string;
  apiBaseUrl?: string;
  checkoutUrl?: string;
  storageKey?: string;
  offlineGraceMs?: number;
  defaultLabel?: string;
  fetchImpl?: FetchLike;
  storage?: LicenseStorageAdapter;
  now?: () => number;
}

export interface PolarLicenseClient {
  activateLicense(key: string, label?: string): Promise<PolarActionResult>;
  validateLicense(key?: string, activationId?: string | null): Promise<PolarActionResult>;
  deactivateLicense(key?: string, activationId?: string | null): Promise<PolarActionResult>;
  getStoredLicense(): Promise<PolarLicenseRecord | null>;
  getProStatus(): Promise<PolarProStatus>;
  isProActive(gateOptions?: { revalidate?: boolean }): Promise<boolean>;
  readonly checkoutUrl: string;
}

/**
 * In-memory storage adapter for deterministic unit tests and fallback environments.
 */
export function createMemoryStorageAdapter(
  initialData: Record<string, PolarLicenseRecord> = {}
): LicenseStorageAdapter {
  const store = new Map<string, PolarLicenseRecord>(Object.entries(initialData));
  return {
    async get(key: string): Promise<PolarLicenseRecord | null> {
      return store.has(key) ? structuredClone(store.get(key)!) : null;
    },
    async set(key: string, value: PolarLicenseRecord): Promise<void> {
      store.set(key, structuredClone(value));
    },
    async remove(key: string): Promise<void> {
      store.delete(key);
    }
  };
}

/**
 * Masks a license key for safe UI display (e.g., "CTXP-****-8F2A").
 */
export function maskLicenseKey(key: string): string {
  if (typeof key !== 'string') return '';
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '****';
  return `${trimmed.slice(0, 4)}-****-${trimmed.slice(-4)}`;
}

function normalizeKey(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

function extractDetailText(payload: unknown): string {
  if (!payload) return '';
  if (typeof payload === 'string') return payload;
  if (typeof payload !== 'object') return '';
  const obj = payload as Record<string, unknown>;
  if (typeof obj.detail === 'string') return obj.detail;
  if (Array.isArray(obj.detail)) {
    return obj.detail
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && 'msg' in item) {
          return String((item as Record<string, unknown>).msg);
        }
        return '';
      })
      .filter(Boolean)
      .join('; ');
  }
  if (typeof obj.error_description === 'string') return obj.error_description;
  if (typeof obj.message === 'string') return obj.message;
  if (typeof obj.error === 'string') return obj.error;
  return '';
}

function isTimestampExpired(isoString: string | null | undefined, nowMs: number): boolean {
  if (!isoString) return false;
  const parsed = Date.parse(isoString);
  if (!Number.isFinite(parsed)) return false;
  return parsed <= nowMs;
}

function classifyHttpError(httpStatus: number, payload: unknown): PolarLicenseError {
  const detail = extractDetailText(payload);
  const lower = detail.toLowerCase();

  if (httpStatus === 404) {
    return new PolarLicenseError(
      POLAR_ERROR_CODES.INVALID_KEY,
      DEFAULT_ERROR_MESSAGES[POLAR_ERROR_CODES.INVALID_KEY],
      { httpStatus, retryable: false, details: payload }
    );
  }

  if (
    /activation/.test(lower) &&
    /(limit|exceed|maximum|max\b|reached|quota|slots?)/.test(lower)
  ) {
    return new PolarLicenseError(
      POLAR_ERROR_CODES.ACTIVATION_LIMIT_REACHED,
      DEFAULT_ERROR_MESSAGES[POLAR_ERROR_CODES.ACTIVATION_LIMIT_REACHED],
      { httpStatus, retryable: false, details: payload }
    );
  }

  if (/(revok|expir|disabl|inactive|not granted|cancel)/.test(lower)) {
    return new PolarLicenseError(
      POLAR_ERROR_CODES.EXPIRED_OR_REVOKED,
      DEFAULT_ERROR_MESSAGES[POLAR_ERROR_CODES.EXPIRED_OR_REVOKED],
      { httpStatus, retryable: false, details: payload }
    );
  }

  if (httpStatus === 403) {
    return new PolarLicenseError(
      POLAR_ERROR_CODES.EXPIRED_OR_REVOKED,
      DEFAULT_ERROR_MESSAGES[POLAR_ERROR_CODES.EXPIRED_OR_REVOKED],
      { httpStatus, retryable: false, details: payload }
    );
  }

  if (httpStatus === 400 || httpStatus === 422) {
    return new PolarLicenseError(
      POLAR_ERROR_CODES.INVALID_KEY,
      detail || DEFAULT_ERROR_MESSAGES[POLAR_ERROR_CODES.INVALID_KEY],
      { httpStatus, retryable: false, details: payload }
    );
  }

  return new PolarLicenseError(
    POLAR_ERROR_CODES.NETWORK_ERROR,
    DEFAULT_ERROR_MESSAGES[POLAR_ERROR_CODES.NETWORK_ERROR],
    { httpStatus, retryable: httpStatus >= 500 || httpStatus === 429, details: payload }
  );
}

async function parseResponseBody(response: FetchLikeResponse): Promise<unknown> {
  if (!response || response.status === 204) return null;
  const text = typeof response.text === 'function' ? await response.text() : '';
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function createPolarLicenseClient(options: PolarClientOptions = {}): PolarLicenseClient {
  const organizationId = options.organizationId || POLAR_CONFIG.organizationId;
  const apiBaseUrl = (options.apiBaseUrl || POLAR_CONFIG.apiBaseUrl).replace(/\/+$/, '');
  const checkoutUrl = options.checkoutUrl || POLAR_CONFIG.checkoutUrl;
  const storageKey = options.storageKey || POLAR_CONFIG.storageKey;
  const offlineGraceMs =
    typeof options.offlineGraceMs === 'number' && options.offlineGraceMs >= 0
      ? options.offlineGraceMs
      : POLAR_CONFIG.offlineGraceMs;
  const defaultLabel = options.defaultLabel || POLAR_CONFIG.defaultLabel;
  const storage = options.storage || createMemoryStorageAdapter();
  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  const resolveFetch = (): FetchLike => {
    if (typeof options.fetchImpl === 'function') return options.fetchImpl;
    if (typeof globalThis.fetch === 'function') {
      return globalThis.fetch.bind(globalThis) as unknown as FetchLike;
    }
    throw new PolarLicenseError(
      POLAR_ERROR_CODES.NETWORK_ERROR,
      'Fetch API is unavailable in this runtime.',
      { retryable: false }
    );
  };

  async function postPortal(
    endpoint: 'activate' | 'validate' | 'deactivate',
    body: Record<string, unknown>
  ): Promise<{ status: number; payload: Record<string, unknown> }> {
    const fetchFn = resolveFetch();
    let response: FetchLikeResponse;
    try {
      response = await fetchFn(`${apiBaseUrl}/${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify(body)
      });
    } catch (err) {
      throw new PolarLicenseError(
        POLAR_ERROR_CODES.NETWORK_ERROR,
        DEFAULT_ERROR_MESSAGES[POLAR_ERROR_CODES.NETWORK_ERROR],
        {
          retryable: true,
          details: err instanceof Error ? err.message : String(err)
        }
      );
    }

    const payload = await parseResponseBody(response);
    if (!response.ok) {
      throw classifyHttpError(response.status, payload);
    }
    return {
      status: response.status,
      payload: (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    };
  }

  async function getStoredLicense(): Promise<PolarLicenseRecord | null> {
    const stored = await storage.get(storageKey);
    if (!stored || typeof stored !== 'object' || !stored.key) return null;
    return stored;
  }

  function evaluateOfflineLicense(stored: PolarLicenseRecord | null, nowMs: number) {
    if (!stored || !stored.key) {
      return {
        active: false,
        offlineGrace: false,
        graceRemainingMs: 0,
        reason: null as PolarErrorCode | null,
        error: null as PolarLicenseError | null
      };
    }

    if (stored.status !== 'granted' || isTimestampExpired(stored.expiresAt, nowMs)) {
      return {
        active: false,
        offlineGrace: false,
        graceRemainingMs: 0,
        reason: POLAR_ERROR_CODES.EXPIRED_OR_REVOKED as PolarErrorCode,
        error: new PolarLicenseError(POLAR_ERROR_CODES.EXPIRED_OR_REVOKED)
      };
    }

    const lastValidated = Number(stored.lastValidatedAt);
    if (!Number.isFinite(lastValidated)) {
      return {
        active: false,
        offlineGrace: false,
        graceRemainingMs: 0,
        reason: POLAR_ERROR_CODES.OFFLINE_GRACE_EXPIRED as PolarErrorCode,
        error: new PolarLicenseError(POLAR_ERROR_CODES.OFFLINE_GRACE_EXPIRED)
      };
    }

    const elapsedMs = Math.max(0, nowMs - lastValidated);
    const graceRemainingMs = Math.max(0, offlineGraceMs - elapsedMs);
    if (elapsedMs > offlineGraceMs) {
      return {
        active: false,
        offlineGrace: false,
        graceRemainingMs: 0,
        reason: POLAR_ERROR_CODES.OFFLINE_GRACE_EXPIRED as PolarErrorCode,
        error: new PolarLicenseError(POLAR_ERROR_CODES.OFFLINE_GRACE_EXPIRED)
      };
    }

    return {
      active: true,
      offlineGrace: true,
      graceRemainingMs,
      reason: null as PolarErrorCode | null,
      error: null as PolarLicenseError | null
    };
  }

  async function activateLicense(key: string, label = defaultLabel): Promise<PolarActionResult> {
    const cleanKey = normalizeKey(key);
    if (!cleanKey) {
      return {
        ok: false,
        active: false,
        offlineGrace: false,
        license: null,
        error: new PolarLicenseError(POLAR_ERROR_CODES.INVALID_KEY)
      };
    }

    try {
      const { payload } = await postPortal('activate', {
        key: cleanKey,
        organization_id: organizationId,
        label: String(label || defaultLabel).slice(0, 80)
      });

      const nowMs = now();
      const licenseObj = (
        payload.license_key && typeof payload.license_key === 'object'
          ? payload.license_key
          : payload
      ) as Record<string, unknown>;
      const status = typeof licenseObj.status === 'string' ? licenseObj.status : 'granted';
      const expiresAt = typeof licenseObj.expires_at === 'string' ? licenseObj.expires_at : null;
      const activationId =
        typeof payload.id === 'string'
          ? payload.id
          : typeof payload.activation_id === 'string'
            ? payload.activation_id
            : null;

      if (status !== 'granted' || isTimestampExpired(expiresAt, nowMs)) {
        const lockedRecord: PolarLicenseRecord = {
          key: cleanKey,
          activationId,
          status: status === 'granted' ? 'expired' : status,
          expiresAt,
          label: String(label || defaultLabel).slice(0, 80),
          activatedAt: nowMs,
          lastValidatedAt: nowMs
        };
        await storage.set(storageKey, lockedRecord);
        return {
          ok: false,
          active: false,
          offlineGrace: false,
          license: lockedRecord,
          error: new PolarLicenseError(POLAR_ERROR_CODES.EXPIRED_OR_REVOKED)
        };
      }

      const record: PolarLicenseRecord = {
        key: cleanKey,
        activationId,
        status: 'granted',
        expiresAt,
        label: String(label || defaultLabel).slice(0, 80),
        activatedAt: nowMs,
        lastValidatedAt: nowMs
      };
      await storage.set(storageKey, record);

      return {
        ok: true,
        active: true,
        offlineGrace: false,
        graceRemainingMs: offlineGraceMs,
        license: record,
        error: null
      };
    } catch (err) {
      const licenseErr =
        err instanceof PolarLicenseError
          ? err
          : new PolarLicenseError(
              POLAR_ERROR_CODES.NETWORK_ERROR,
              err instanceof Error ? err.message : undefined
            );
      return {
        ok: false,
        active: false,
        offlineGrace: false,
        license: await getStoredLicense(),
        error: licenseErr
      };
    }
  }

  async function validateLicense(
    key?: string,
    activationId?: string | null
  ): Promise<PolarActionResult> {
    const stored = await getStoredLicense();
    const cleanKey = normalizeKey(key || stored?.key || '');
    const resolvedActivationId =
      activationId !== undefined ? activationId : stored?.activationId ?? null;

    if (!cleanKey) {
      return {
        ok: false,
        active: false,
        offlineGrace: false,
        license: null,
        error: new PolarLicenseError(POLAR_ERROR_CODES.INVALID_KEY)
      };
    }

    const requestBody: Record<string, unknown> = {
      key: cleanKey,
      organization_id: organizationId
    };
    if (resolvedActivationId) {
      requestBody.activation_id = resolvedActivationId;
    }

    try {
      const { payload } = await postPortal('validate', requestBody);
      const nowMs = now();
      const licenseObj = (
        payload.license_key && typeof payload.license_key === 'object'
          ? payload.license_key
          : payload
      ) as Record<string, unknown>;
      const status = typeof licenseObj.status === 'string' ? licenseObj.status : 'granted';
      const expiresAt =
        typeof licenseObj.expires_at === 'string'
          ? licenseObj.expires_at
          : licenseObj.expires_at === null
            ? null
            : stored?.expiresAt ?? null;
      const activationObj =
        payload.activation && typeof payload.activation === 'object'
          ? (payload.activation as Record<string, unknown>)
          : null;
      const nextActivationId =
        typeof activationObj?.id === 'string' ? activationObj.id : resolvedActivationId;

      if (status !== 'granted' || isTimestampExpired(expiresAt, nowMs)) {
        const lockedRecord: PolarLicenseRecord = {
          ...(stored || { activatedAt: nowMs }),
          key: cleanKey,
          activationId: nextActivationId,
          status: status === 'granted' ? 'expired' : status,
          expiresAt,
          lastValidatedAt: nowMs
        };
        await storage.set(storageKey, lockedRecord);
        return {
          ok: false,
          active: false,
          offlineGrace: false,
          license: lockedRecord,
          error: new PolarLicenseError(POLAR_ERROR_CODES.EXPIRED_OR_REVOKED)
        };
      }

      const updatedRecord: PolarLicenseRecord = {
        ...(stored || { activatedAt: nowMs }),
        key: cleanKey,
        activationId: nextActivationId,
        status: 'granted',
        expiresAt,
        activatedAt: stored?.activatedAt || nowMs,
        lastValidatedAt: nowMs
      };
      await storage.set(storageKey, updatedRecord);

      return {
        ok: true,
        active: true,
        offlineGrace: false,
        graceRemainingMs: offlineGraceMs,
        license: updatedRecord,
        error: null
      };
    } catch (err) {
      const licenseErr =
        err instanceof PolarLicenseError
          ? err
          : new PolarLicenseError(
              POLAR_ERROR_CODES.NETWORK_ERROR,
              err instanceof Error ? err.message : undefined
            );

      // Permanent revocation or invalidation immediately locks Pro locally
      if (
        licenseErr.code === POLAR_ERROR_CODES.EXPIRED_OR_REVOKED ||
        licenseErr.code === POLAR_ERROR_CODES.INVALID_KEY
      ) {
        if (stored && stored.key === cleanKey) {
          const lockedRecord: PolarLicenseRecord = {
            ...stored,
            status:
              licenseErr.code === POLAR_ERROR_CODES.EXPIRED_OR_REVOKED ? 'revoked' : 'invalid',
            lastValidatedAt: now()
          };
          await storage.set(storageKey, lockedRecord);
          return {
            ok: false,
            active: false,
            offlineGrace: false,
            license: lockedRecord,
            error: licenseErr
          };
        }
        return {
          ok: false,
          active: false,
          offlineGrace: false,
          license: null,
          error: licenseErr
        };
      }

      // Network/transient outage: check 7-day offline grace window
      if (licenseErr.code === POLAR_ERROR_CODES.NETWORK_ERROR && stored && stored.key === cleanKey) {
        const offline = evaluateOfflineLicense(stored, now());
        if (offline.active) {
          return {
            ok: true,
            active: true,
            offlineGrace: true,
            graceRemainingMs: offline.graceRemainingMs,
            license: stored,
            error: null
          };
        }
        return {
          ok: false,
          active: false,
          offlineGrace: false,
          graceRemainingMs: 0,
          license: stored,
          error: offline.error || licenseErr
        };
      }

      return {
        ok: false,
        active: false,
        offlineGrace: false,
        license: stored,
        error: licenseErr
      };
    }
  }

  async function deactivateLicense(
    key?: string,
    activationId?: string | null
  ): Promise<PolarActionResult> {
    const stored = await getStoredLicense();
    const cleanKey = normalizeKey(key || stored?.key || '');
    const resolvedActivationId =
      activationId !== undefined ? activationId : stored?.activationId ?? null;

    if (!cleanKey) {
      await storage.remove(storageKey);
      return {
        ok: true,
        active: false,
        offlineGrace: false,
        license: null,
        error: null
      };
    }

    const requestBody: Record<string, unknown> = {
      key: cleanKey,
      organization_id: organizationId
    };
    if (resolvedActivationId) {
      requestBody.activation_id = resolvedActivationId;
    }

    try {
      await postPortal('deactivate', requestBody);
      await storage.remove(storageKey);
      return {
        ok: true,
        active: false,
        offlineGrace: false,
        license: null,
        error: null
      };
    } catch (err) {
      const licenseErr =
        err instanceof PolarLicenseError
          ? err
          : new PolarLicenseError(
              POLAR_ERROR_CODES.NETWORK_ERROR,
              err instanceof Error ? err.message : undefined
            );

      if (
        licenseErr.code === POLAR_ERROR_CODES.INVALID_KEY ||
        licenseErr.code === POLAR_ERROR_CODES.EXPIRED_OR_REVOKED
      ) {
        await storage.remove(storageKey);
      }

      return {
        ok: false,
        active: false,
        offlineGrace: false,
        license: await getStoredLicense(),
        error: licenseErr
      };
    }
  }

  async function getProStatus(): Promise<PolarProStatus> {
    const stored = await getStoredLicense();
    if (!stored) {
      return {
        active: false,
        offlineGrace: false,
        graceRemainingMs: 0,
        reason: null,
        maskedKey: '',
        license: null,
        checkoutUrl
      };
    }

    const evalResult = evaluateOfflineLicense(stored, now());
    return {
      active: evalResult.active,
      offlineGrace: evalResult.active ? evalResult.offlineGrace : false,
      graceRemainingMs: evalResult.graceRemainingMs,
      reason: evalResult.reason,
      error: evalResult.error,
      maskedKey: maskLicenseKey(stored.key),
      license: stored,
      checkoutUrl
    };
  }

  async function isProActive(gateOptions: { revalidate?: boolean } = {}): Promise<boolean> {
    if (gateOptions.revalidate) {
      const res = await validateLicense();
      return Boolean(res.active);
    }
    const status = await getProStatus();
    return Boolean(status.active);
  }

  return {
    activateLicense,
    validateLicense,
    deactivateLicense,
    getStoredLicense,
    getProStatus,
    isProActive,
    checkoutUrl
  };
}
