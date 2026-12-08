import { App, PluginSettingTab, Setting } from 'obsidian';
import type ContextPackPlugin from './main';
import type { ContextProfile } from './core/types';

function parseCsvList(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export class ContextPackSettingTab extends PluginSettingTab {
  private readonly plugin: ContextPackPlugin;

  constructor(app: App, plugin: ContextPackPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass('contextpack-settings');

    this.renderGeneralSection(containerEl);
    this.renderPrivacySection(containerEl);
    this.renderProfilesSection(containerEl);
  }

  private renderGeneralSection(containerEl: HTMLElement): void {
    const section = containerEl.createDiv({ cls: 'contextpack-settings-section' });
    new Setting(section).setName('Compiler Defaults').setHeading();

    new Setting(section)
      .setName('Default Token Budget')
      .setDesc('Target token ceiling for Smart Pack (e.g. 4000, 8000, 16000, 32000).')
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.defaultTokenBudget))
          .onChange(async (value) => {
            const parsed = Number.parseInt(value, 10);
            if (Number.isFinite(parsed) && parsed >= 256) {
              this.plugin.settings.defaultTokenBudget = parsed;
              await this.plugin.saveSettings();
            }
          })
      );

    new Setting(section)
      .setName('Include YAML Frontmatter Summary')
      .setDesc('Prepend a compact metadata line extracted from each note frontmatter.')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.includeFrontmatterSummary)
          .onChange(async (value) => {
            this.plugin.settings.includeFrontmatterSummary = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(section)
      .setName('Strip Embedded Base64 Payloads')
      .setDesc('Replace inline base64 images/blobs with a compact placeholder to prevent token bloat.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.stripBase64).onChange(async (value) => {
          this.plugin.settings.stripBase64 = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(section)
      .setName('Show Status Bar Token Preview')
      .setDesc('Display estimated token count for the active note in Obsidian status bar.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.showStatusBarTokens).onChange(async (value) => {
          this.plugin.settings.showStatusBarTokens = value;
          await this.plugin.saveSettings();
          this.plugin.refreshStatusBar();
        })
      );
  }

  private renderPrivacySection(containerEl: HTMLElement): void {
    const section = containerEl.createDiv({ cls: 'contextpack-settings-section' });
    new Setting(section).setName('Privacy & Secret Shield').setHeading();

    new Setting(section)
      .setName('Enable Privacy Shield')
      .setDesc('Exclude private tags/folders and redact secrets before copy or export.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.privacy.enabled).onChange(async (value) => {
          this.plugin.settings.privacy.enabled = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(section)
      .setName('Excluded Tags')
      .setDesc('Comma-separated tags to exclude (including nested tags like #private/journal).')
      .addText((text) =>
        text
          .setValue(this.plugin.settings.privacy.excludeTags.join(', '))
          .onChange(async (value) => {
            this.plugin.settings.privacy.excludeTags = parseCsvList(value);
            await this.plugin.saveSettings();
          })
      );

    new Setting(section)
      .setName('Excluded Folders')
      .setDesc('Comma-separated vault folder prefixes to never include in context packs.')
      .addText((text) =>
        text
          .setValue(this.plugin.settings.privacy.excludeFolders.join(', '))
          .onChange(async (value) => {
            this.plugin.settings.privacy.excludeFolders = parseCsvList(value);
            await this.plugin.saveSettings();
          })
      );

    new Setting(section)
      .setName('Redact High-Confidence Secrets')
      .setDesc('Automatically scrub API keys, AWS keys, GitHub tokens, Slack tokens, JWTs, and PEM keys.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.privacy.redactSecrets).onChange(async (value) => {
          this.plugin.settings.privacy.redactSecrets = value;
          await this.plugin.saveSettings();
        })
      );
  }

  private renderProfilesSection(containerEl: HTMLElement): void {
    const section = containerEl.createDiv({ cls: 'contextpack-settings-section' });
    new Setting(section)
      .setName('Saved Context Profiles — CLAUDE.md / CONTEXT.md Export')
      .setHeading();

    for (let idx = 0; idx < this.plugin.settings.profiles.length; idx++) {
      const profile = this.plugin.settings.profiles[idx];
      this.renderProfileCard(section, profile, idx);
    }

    new Setting(section)
      .setName('Add Context Profile')
      .setDesc('Create a reusable scope profile for 1-click export to CLAUDE.md or CONTEXT.md.')
      .addButton((btn) =>
        btn
          .setButtonText('+ New Profile')
          .setCta()
          .onClick(async () => {
            const nextNum = this.plugin.settings.profiles.length + 1;
            this.plugin.settings.profiles.push({
              id: `profile-${Date.now()}`,
              name: `Context Profile ${nextNum}`,
              seedPaths: [],
              folders: [],
              tags: [],
              tokenBudget: this.plugin.settings.defaultTokenBudget,
              maxHops: 2,
              includeBacklinks: true,
              outputPath: 'CONTEXT.md'
            });
            await this.plugin.saveSettings();
            this.display();
          })
      );
  }

  private renderProfileCard(container: HTMLElement, profile: ContextProfile, index: number): void {
    const card = container.createDiv({ cls: 'contextpack-profile-card' });

    new Setting(card)
      .setName(`Profile: ${profile.name}`)
      .addButton((btn) =>
        btn
          .setButtonText('Export Now')
          .setCta()
          .onClick(async () => {
            await this.plugin.exportProfileById(profile.id);
          })
      )
      .addButton((btn) =>
        btn
          .setButtonText('Delete')
          .setWarning()
          .onClick(async () => {
            this.plugin.settings.profiles.splice(index, 1);
            await this.plugin.saveSettings();
            this.display();
          })
      );

    new Setting(card).setName('Name').addText((text) =>
      text.setValue(profile.name).onChange(async (v) => {
        profile.name = v.trim() || 'Untitled Profile';
        await this.plugin.saveSettings();
      })
    );

    new Setting(card).setName('Output File Path').addText((text) =>
      text.setPlaceholder('CLAUDE.md').setValue(profile.outputPath).onChange(async (v) => {
        profile.outputPath = v.trim() || 'CONTEXT.md';
        await this.plugin.saveSettings();
      })
    );

    new Setting(card).setName('Seed Note Paths (CSV)').addText((text) =>
      text
        .setPlaceholder('Architecture/Overview.md, Roadmap.md')
        .setValue(profile.seedPaths.join(', '))
        .onChange(async (v) => {
          profile.seedPaths = parseCsvList(v);
          await this.plugin.saveSettings();
        })
    );

    new Setting(card).setName('Folders (CSV)').addText((text) =>
      text
        .setPlaceholder('Architecture, Specs')
        .setValue(profile.folders.join(', '))
        .onChange(async (v) => {
          profile.folders = parseCsvList(v);
          await this.plugin.saveSettings();
        })
    );

    new Setting(card).setName('Tags (CSV)').addText((text) =>
      text
        .setPlaceholder('#architecture, #adr')
        .setValue(profile.tags.join(', '))
        .onChange(async (v) => {
          profile.tags = parseCsvList(v);
          await this.plugin.saveSettings();
        })
    );

    new Setting(card).setName('Token Budget').addText((text) =>
      text.setValue(String(profile.tokenBudget)).onChange(async (v) => {
        const parsed = Number.parseInt(v, 10);
        if (Number.isFinite(parsed) && parsed >= 256) {
          profile.tokenBudget = parsed;
          await this.plugin.saveSettings();
        }
      })
    );
  }
}
