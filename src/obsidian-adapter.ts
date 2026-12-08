import { App, TFile, normalizePath, requestUrl } from 'obsidian';
import type { PolarLicenseRecord, VaultNote } from './core/types';
import type { FetchLike, LicenseStorageAdapter } from './core/polar-license';

/**
 * Loads all Markdown notes from the active Obsidian vault into pure VaultNote records.
 */
export async function loadVaultNotes(app: App): Promise<VaultNote[]> {
  const files = app.vault.getMarkdownFiles();
  const notes = await Promise.all(
    files.map(async (file: TFile): Promise<VaultNote> => {
      const content = await app.vault.cachedRead(file);
      return {
        path: file.path,
        basename: file.basename,
        content,
        mtime: file.stat?.mtime,
        size: file.stat?.size
      };
    })
  );
  return notes;
}

/**
 * Writes or updates a Markdown file inside the vault, creating parent folders if needed.
 */
export async function writeVaultMarkdownFile(
  app: App,
  rawPath: string,
  content: string
): Promise<TFile> {
  const cleanPath = normalizePath(rawPath.endsWith('.md') ? rawPath : `${rawPath}.md`);
  const parts = cleanPath.split('/');
  if (parts.length > 1) {
    let current = '';
    for (let i = 0; i < parts.length - 1; i++) {
      current = current ? `${current}/${parts[i]}` : parts[i];
      if (!app.vault.getAbstractFileByPath(current)) {
        await app.vault.createFolder(current);
      }
    }
  }

  const existing = app.vault.getAbstractFileByPath(cleanPath);
  if (existing instanceof TFile) {
    await app.vault.modify(existing, content);
    return existing;
  }

  return app.vault.create(cleanPath, content);
}

/**
 * Wraps Obsidian's `requestUrl` into the pure `FetchLike` contract so Polar Customer Portal
 * requests work reliably across Desktop and Mobile without browser CORS restrictions.
 */
export function createObsidianFetchAdapter(): FetchLike {
  return async (url, init) => {
    const response = await requestUrl({
      url,
      method: init.method,
      headers: init.headers,
      body: init.body,
      throw: false
    });
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      text: async () => response.text ?? ''
    };
  };
}

/**
 * Persists the Polar license record inside the plugin's own `data.json` settings object.
 */
export function createPluginSettingsStorageAdapter(
  getRecord: () => PolarLicenseRecord | null,
  setRecord: (record: PolarLicenseRecord | null) => Promise<void>
): LicenseStorageAdapter {
  return {
    async get(): Promise<PolarLicenseRecord | null> {
      const rec = getRecord();
      return rec ? { ...rec } : null;
    },
    async set(_key: string, value: PolarLicenseRecord): Promise<void> {
      await setRecord({ ...value });
    },
    async remove(): Promise<void> {
      await setRecord(null);
    }
  };
}
