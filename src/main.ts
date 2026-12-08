import { MarkdownView, Notice, Plugin, TFile } from 'obsidian';
import type { ContextPackSettings } from './core/types';
import {
  DEFAULT_SETTINGS,
  compileFreeContext,
  compileProfileContext
} from './core/context-compiler';
import { estimateTokens, formatTokenCount } from './core/token-estimator';
import { auditVaultBloat, DEFAULT_PRIVACY_CONFIG } from './core/privacy-shield';
import {
  loadVaultNotes,
  writeVaultMarkdownFile
} from './obsidian-adapter';
import { ContextPackModal, type ContextModalMode } from './modals/context-modal';
import { BloatAuditModal } from './modals/bloat-audit-modal';
import { ContextPackSettingTab } from './settings-tab';

export default class ContextPackPlugin extends Plugin {
  settings: ContextPackSettings = { ...DEFAULT_SETTINGS };

  private statusBarEl: HTMLElement | null = null;
  private statusDebounceTimer: number | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();

    // Ribbon Icon: 1-click open ContextPack modal for current note
    this.addRibbonIcon('package', 'ContextPack: Compile AI Context', () => {
      void this.openContextModal('smart');
    });

    // Status Bar: Live token count preview for active note
    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass('contextpack-status-bar');
    this.statusBarEl.setAttr('aria-label', 'ContextPack token estimate (click to compile)');
    this.registerDomEvent(this.statusBarEl, 'click', () => {
      void this.openContextModal('smart');
    });

    // Command 1: Instant 1-click copy current note + 1-hop wikilinks (with Privacy Shield)
    this.addCommand({
      id: 'compile-free-copy',
      name: 'Compile current note + 1-hop links (Copy to clipboard)',
      callback: () => {
        void this.copyFreeContextForActiveNote();
      }
    });

    // Command 2: Open interactive modal with breakdown & controls
    this.addCommand({
      id: 'open-contextpack-modal',
      name: 'Open ContextPack preview & token breakdown',
      callback: () => {
        void this.openContextModal('smart');
      }
    });

    // Command 3: Smart Pack with 2-hop + backlinks + token budget
    this.addCommand({
      id: 'smart-pack-pro',
      name: 'Smart Pack with Token Budget (2-hop + backlinks)',
      callback: () => {
        void this.openContextModal('smart');
      }
    });

    // Command 4: Export Saved Context Profile to CLAUDE.md / CONTEXT.md
    this.addCommand({
      id: 'export-profile-pro',
      name: 'Export Saved Context Profile to CLAUDE.md / CONTEXT.md',
      callback: () => {
        void this.exportDefaultProfile();
      }
    });

    // Command 5: Vault Token Bloat Audit
    this.addCommand({
      id: 'vault-bloat-audit-pro',
      name: 'Run Vault Token Bloat Audit',
      callback: () => {
        void this.openBloatAuditModal();
      }
    });

    this.addSettingTab(new ContextPackSettingTab(this.app, this));

    // Keep status bar synced with active note edits
    this.registerEvent(
      this.app.workspace.on('active-leaf-change', () => {
        this.refreshStatusBar();
      })
    );
    this.registerEvent(
      this.app.workspace.on('editor-change', () => {
        this.scheduleStatusBarRefresh();
      })
    );

    this.refreshStatusBar();
  }

  onunload(): void {
    if (this.statusDebounceTimer !== null) {
      window.clearTimeout(this.statusDebounceTimer);
      this.statusDebounceTimer = null;
    }
  }

  async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<ContextPackSettings> | null;
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...(loaded || {}),
      privacy: {
        ...DEFAULT_PRIVACY_CONFIG,
        ...(loaded?.privacy || {})
      },
      profiles: Array.isArray(loaded?.profiles)
        ? loaded.profiles
        : DEFAULT_SETTINGS.profiles.map((p) => ({ ...p }))
    };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private getActiveMarkdownFile(): TFile | null {
    const activeFile = this.app.workspace.getActiveFile();
    if (activeFile && activeFile.extension === 'md') {
      return activeFile;
    }
    return null;
  }

  private scheduleStatusBarRefresh(): void {
    if (this.statusDebounceTimer !== null) {
      window.clearTimeout(this.statusDebounceTimer);
    }
    this.statusDebounceTimer = window.setTimeout(() => {
      this.statusDebounceTimer = null;
      this.refreshStatusBar();
    }, 300);
  }

  refreshStatusBar(): void {
    if (!this.statusBarEl) return;
    if (!this.settings.showStatusBarTokens) {
      this.statusBarEl.textContent = '';
      return;
    }

    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || !view.file) {
      this.statusBarEl.textContent = 'ContextPack';
      return;
    }

    const content = view.editor ? view.editor.getValue() : '';
    const tokens = estimateTokens(content);
    this.statusBarEl.textContent = `ContextPack: ~${formatTokenCount(tokens)} tok`;
  }

  async copyFreeContextForActiveNote(): Promise<void> {
    const activeFile = this.getActiveMarkdownFile();
    if (!activeFile) {
      new Notice('Open a Markdown note first.');
      return;
    }

    const notes = await loadVaultNotes(this.app);
    const result = compileFreeContext(activeFile.path, notes, {
      stripBase64: this.settings.stripBase64,
      includeFrontmatterSummary: this.settings.includeFrontmatterSummary,
      privacy: this.settings.privacy
    });

    await navigator.clipboard.writeText(result.markdown);
    new Notice(
      `ContextPack copied ${result.included.length} note(s) (~${result.totalTokens.toLocaleString()} tokens).`
    );
  }

  async openContextModal(initialMode: ContextModalMode = 'smart'): Promise<void> {
    const activeFile = this.getActiveMarkdownFile();
    if (!activeFile) {
      new Notice('Open a Markdown note first.');
      return;
    }

    const notes = await loadVaultNotes(this.app);
    const modal = new ContextPackModal(this.app, {
      seedPath: activeFile.path,
      notes,
      settings: this.settings,
      initialMode
    });
    modal.open();
  }

  async exportDefaultProfile(): Promise<void> {
    if (this.settings.profiles.length === 0) {
      new Notice('No Context Profiles configured yet. Add one in ContextPack Settings.');
      return;
    }
    await this.exportProfileById(this.settings.profiles[0].id);
  }

  async exportProfileById(profileId: string): Promise<void> {
    const profile = this.settings.profiles.find((p) => p.id === profileId);
    if (!profile) {
      new Notice('Context Profile not found.');
      return;
    }

    const notes = await loadVaultNotes(this.app);
    const exported = compileProfileContext(profile, notes, this.settings.privacy);
    const file = await writeVaultMarkdownFile(
      this.app,
      exported.outputPath,
      exported.exportedMarkdown
    );

    new Notice(
      `Exported "${profile.name}" to ${file.path} (${exported.pack.included.length} note(s), ~${exported.exportedTokens.toLocaleString()} tokens).`
    );
  }

  async openBloatAuditModal(): Promise<void> {
    const notes = await loadVaultNotes(this.app);
    const report = auditVaultBloat(notes, 25);
    new BloatAuditModal(this.app, report).open();
  }
}
