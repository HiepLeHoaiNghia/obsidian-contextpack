import { App, Modal, Notice } from 'obsidian';
import type { ContextPackSettings, PackResult, VaultNote } from '../core/types';
import { compileFreeContext, compileProContext } from '../core/context-compiler';
import { formatTokenCount } from '../core/token-estimator';
import { writeVaultMarkdownFile } from '../obsidian-adapter';

export type ContextModalMode = 'smart' | 'quick';

export interface ContextModalOptions {
  seedPath: string;
  notes: VaultNote[];
  settings: ContextPackSettings;
  initialMode?: ContextModalMode;
}

const BUDGET_PRESETS = [4000, 8000, 16000, 32000];

export class ContextPackModal extends Modal {
  private readonly seedPath: string;
  private readonly notes: VaultNote[];
  private readonly settings: ContextPackSettings;

  private mode: ContextModalMode;
  private tokenBudget: number;
  private maxHops: number;
  private includeBacklinks: boolean;
  private currentResult: PackResult | null = null;

  private statsContainer!: HTMLElement;
  private breakdownContainer!: HTMLElement;
  private previewTextarea!: HTMLTextAreaElement;

  constructor(app: App, options: ContextModalOptions) {
    super(app);
    this.seedPath = options.seedPath;
    this.notes = options.notes;
    this.settings = options.settings;
    this.mode = options.initialMode || 'smart';
    this.tokenBudget = options.settings.defaultTokenBudget || 8000;
    this.maxHops = 2;
    this.includeBacklinks = true;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('contextpack-modal');

    const header = contentEl.createDiv({ cls: 'contextpack-header' });
    header.createEl('h2', { text: 'ContextPack — AI Context Compiler' });
    header.createDiv({
      cls: 'contextpack-subtitle',
      text: `Seed note: ${this.seedPath}`
    });

    this.renderModeControls(contentEl);
    this.statsContainer = contentEl.createDiv({ cls: 'contextpack-stats-grid' });
    this.breakdownContainer = contentEl.createDiv({ cls: 'contextpack-breakdown' });

    const previewHeader = contentEl.createDiv({ cls: 'contextpack-section-header' });
    previewHeader.createEl('h3', { text: 'Compiled Markdown Preview' });

    this.previewTextarea = contentEl.createEl('textarea', {
      cls: 'contextpack-preview',
      attr: { readonly: 'true', rows: '12', spellcheck: 'false' }
    });

    this.renderFooterActions(contentEl);
    this.recompute();
  }

  private renderModeControls(container: HTMLElement): void {
    const controls = container.createDiv({ cls: 'contextpack-controls' });

    const modeRow = controls.createDiv({ cls: 'contextpack-control-row' });
    const smartBtn = modeRow.createEl('button', {
      text: 'Smart Pack: 2-Hop + Backlinks + Budget',
      cls: this.mode === 'smart' ? 'mod-cta' : ''
    });
    const quickBtn = modeRow.createEl('button', {
      text: 'Quick: 1-Hop Outgoing Links',
      cls: this.mode === 'quick' ? 'mod-cta' : ''
    });

    smartBtn.addEventListener('click', () => {
      this.mode = 'smart';
      smartBtn.addClass('mod-cta');
      quickBtn.removeClass('mod-cta');
      this.recompute();
    });

    quickBtn.addEventListener('click', () => {
      this.mode = 'quick';
      quickBtn.addClass('mod-cta');
      smartBtn.removeClass('mod-cta');
      this.recompute();
    });

    const budgetRow = controls.createDiv({ cls: 'contextpack-control-row' });
    budgetRow.createSpan({ cls: 'contextpack-label', text: 'Token Budget:' });

    for (const preset of BUDGET_PRESETS) {
      const btn = budgetRow.createEl('button', {
        text: formatTokenCount(preset),
        cls: preset === this.tokenBudget ? 'contextpack-chip is-active' : 'contextpack-chip'
      });
      btn.addEventListener('click', () => {
        this.mode = 'smart';
        this.tokenBudget = preset;
        quickBtn.removeClass('mod-cta');
        smartBtn.addClass('mod-cta');
        budgetRow.querySelectorAll('.contextpack-chip').forEach((el) => el.removeClass('is-active'));
        btn.addClass('is-active');
        this.recompute();
      });
    }

    const backlinkLabel = budgetRow.createEl('label', { cls: 'contextpack-checkbox-label' });
    const backlinkInput = backlinkLabel.createEl('input', {
      type: 'checkbox'
    });
    backlinkInput.checked = this.includeBacklinks;
    backlinkLabel.createSpan({ text: 'Backlinks' });
    backlinkInput.addEventListener('change', () => {
      this.includeBacklinks = backlinkInput.checked;
      if (this.mode === 'smart') this.recompute();
    });
  }

  private renderFooterActions(container: HTMLElement): void {
    const actions = container.createDiv({ cls: 'contextpack-actions' });

    const copyBtn = actions.createEl('button', {
      text: 'Copy Markdown to Clipboard',
      cls: 'mod-cta'
    });
    copyBtn.addEventListener('click', () => {
      void (async () => {
        if (!this.currentResult || !this.currentResult.markdown) {
          new Notice('Nothing to copy.');
          return;
        }
        await navigator.clipboard.writeText(this.currentResult.markdown);
        new Notice(
          `Copied ${this.currentResult.included.length} note(s) (~${this.currentResult.totalTokens.toLocaleString()} tokens).`
        );
      })();
    });

    const exportBtn = actions.createEl('button', {
      text: 'Export to CONTEXT.md'
    });
    exportBtn.addEventListener('click', () => {
      void (async () => {
        if (!this.currentResult || !this.currentResult.markdown) {
          new Notice('Nothing to export.');
          return;
        }
        const target = await writeVaultMarkdownFile(
          this.app,
          'CONTEXT.md',
          this.currentResult.markdown
        );
        new Notice(`Exported context pack to ${target.path}.`);
      })();
    });

    const closeBtn = actions.createEl('button', { text: 'Close' });
    closeBtn.addEventListener('click', () => this.close());
  }

  private recompute(): void {
    if (this.mode === 'smart') {
      this.currentResult = compileProContext(
        {
          seedPath: this.seedPath,
          maxHops: this.maxHops,
          includeBacklinks: this.includeBacklinks,
          tokenBudget: this.tokenBudget,
          stripBase64: this.settings.stripBase64,
          includeFrontmatterSummary: this.settings.includeFrontmatterSummary,
          privacy: this.settings.privacy
        },
        this.notes
      );
    } else {
      this.currentResult = compileFreeContext(this.seedPath, this.notes, {
        stripBase64: this.settings.stripBase64,
        includeFrontmatterSummary: this.settings.includeFrontmatterSummary,
        privacy: this.settings.privacy
      });
    }

    this.renderStats(this.currentResult);
    this.renderBreakdown(this.currentResult);
    this.previewTextarea.value = this.currentResult.markdown;
  }

  private renderStats(result: PackResult): void {
    this.statsContainer.empty();

    const cards: Array<{ label: string; value: string }> = [
      { label: 'Total Tokens', value: result.totalTokens.toLocaleString() },
      { label: 'Notes Included', value: String(result.included.length) },
      { label: 'Tokens Saved', value: result.tokensSaved.toLocaleString() },
      {
        label: 'Privacy Shield',
        value: `${result.excludedPrivate.length} excluded · ${result.totalRedactions} redacted`
      }
    ];

    for (const card of cards) {
      const el = this.statsContainer.createDiv({ cls: 'contextpack-stat-card' });
      el.createDiv({ cls: 'contextpack-stat-value', text: card.value });
      el.createDiv({ cls: 'contextpack-stat-label', text: card.label });
    }
  }

  private renderBreakdown(result: PackResult): void {
    this.breakdownContainer.empty();
    this.breakdownContainer.createEl('h3', { text: 'Per-Note Token Breakdown' });

    if (result.included.length === 0) {
      this.breakdownContainer.createEl('p', {
        cls: 'contextpack-muted',
        text: 'No notes were included (the seed note may be excluded by Privacy Shield).'
      });
      return;
    }

    const list = this.breakdownContainer.createEl('ul', { cls: 'contextpack-note-list' });
    for (const entry of result.included) {
      const item = list.createEl('li', { cls: 'contextpack-note-item' });
      const left = item.createDiv({ cls: 'contextpack-note-path' });
      left.createSpan({ text: entry.path });

      const badgeText =
        entry.direction === 'seed'
          ? 'seed'
          : `${entry.direction} · hop ${entry.hop}`;
      left.createSpan({ cls: 'contextpack-badge', text: badgeText });

      if (entry.truncated) {
        left.createSpan({ cls: 'contextpack-badge is-warn', text: 'truncated' });
      }
      if (entry.redactionCount > 0) {
        left.createSpan({
          cls: 'contextpack-badge is-shield',
          text: `${entry.redactionCount} redacted`
        });
      }

      item.createSpan({
        cls: 'contextpack-note-tokens',
        text: `${entry.packedTokens.toLocaleString()} tok`
      });
    }

    if (result.excludedBudget.length > 0) {
      this.breakdownContainer.createEl('p', {
        cls: 'contextpack-muted',
        text: `${result.excludedBudget.length} lower-ranked note(s) omitted to stay within token budget.`
      });
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
