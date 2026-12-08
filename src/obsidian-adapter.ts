import { App, TFile, normalizePath } from 'obsidian';
import type { VaultNote } from './core/types';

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
