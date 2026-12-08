import { App, Modal } from 'obsidian';
import type { BloatAuditReport } from '../core/types';

export class BloatAuditModal extends Modal {
  private readonly report: BloatAuditReport;

  constructor(app: App, report: BloatAuditReport) {
    super(app);
    this.report = report;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('contextpack-modal');

    contentEl.createEl('h2', { text: 'Vault Token Bloat Audit (Pro)' });

    const summary = contentEl.createDiv({ cls: 'contextpack-stats-grid' });
    const stats = [
      { label: 'Vault Notes', value: this.report.totalVaultNotes.toLocaleString() },
      { label: 'Total Vault Tokens', value: this.report.totalVaultTokens.toLocaleString() },
      { label: 'Embedded Base64 Blobs', value: String(this.report.totalBase64Blobs) },
      { label: 'Base64 Token Waste', value: this.report.totalBase64Tokens.toLocaleString() }
    ];

    for (const stat of stats) {
      const card = summary.createDiv({ cls: 'contextpack-stat-card' });
      card.createDiv({ cls: 'contextpack-stat-value', text: stat.value });
      card.createDiv({ cls: 'contextpack-stat-label', text: stat.label });
    }

    contentEl.createEl('h3', { text: 'Top Token-Heavy Notes' });

    if (this.report.topHeavyNotes.length === 0) {
      contentEl.createEl('p', { cls: 'contextpack-muted', text: 'No Markdown notes found in vault.' });
      return;
    }

    const table = contentEl.createEl('table', { cls: 'contextpack-audit-table' });
    const thead = table.createEl('thead');
    const headRow = thead.createEl('tr');
    for (const col of ['Note', 'Tokens', 'Base64 Blobs', 'Flags']) {
      headRow.createEl('th', { text: col });
    }

    const tbody = table.createEl('tbody');
    for (const entry of this.report.topHeavyNotes) {
      const row = tbody.createEl('tr');

      const pathCell = row.createEl('td');
      const link = pathCell.createEl('a', {
        text: entry.path,
        cls: 'contextpack-audit-link',
        href: '#'
      });
      link.addEventListener('click', (evt) => {
        evt.preventDefault();
        void this.app.workspace.openLinkText(entry.path, '', false);
        this.close();
      });

      row.createEl('td', { text: entry.totalTokens.toLocaleString() });
      row.createEl('td', {
        text:
          entry.base64BlobCount > 0
            ? `${entry.base64BlobCount} (~${entry.base64Tokens.toLocaleString()} tok)`
            : '0'
      });

      const flagCell = row.createEl('td');
      if (entry.flags.length === 0) {
        flagCell.createSpan({ cls: 'contextpack-muted', text: 'OK' });
      } else {
        for (const flag of entry.flags) {
          flagCell.createSpan({ cls: 'contextpack-badge is-warn', text: flag });
        }
      }
    }

    const actions = contentEl.createDiv({ cls: 'contextpack-actions' });
    const closeBtn = actions.createEl('button', { text: 'Close', cls: 'mod-cta' });
    closeBtn.addEventListener('click', () => this.close());
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
