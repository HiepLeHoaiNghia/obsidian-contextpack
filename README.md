# ContextPack for Obsidian

Compile your Obsidian notes, `[[wikilinks]]`, and backlinks into clean, token-budgeted Markdown context packs for AI coding agents and LLMs (Claude Code, Cursor, Codex, ChatGPT, Windsurf) — **100% free, MIT open-source, local-only, and completely offline**.

![ContextPack modal previewing 2-hop graph compilation, backlinks, token budget, and Privacy & Secret Shield](https://raw.githubusercontent.com/HiepLeHoaiNghia/obsidian-contextpack/main/docs/assets/contextpack-demo.png)

## Features (100% Free · MIT License)

- **Smart Pack (2-Hop + Backlinks + Token Budget)**: Traverses outgoing `[[wikilinks]]` and incoming backlinks up to 2 hops (cycle-safe), ranks notes by hop distance + local Unicode TF-IDF relevance (works with English, Vietnamese, CJK, and European vaults), strips embedded base64 blobs, and fits maximum relevant context strictly `<= tokenBudget` (`4k`, `8k`, `16k`, `32k`, or custom).
- **1-Click Quick 1-Hop Copy**: Compiles the active note + direct outgoing links (`[[Note]]`, `[[Note|Alias]]`, `[[Note#Heading]]`, `![[Embed]]`), strips noisy boilerplate and Obsidian comments, keeps a compact YAML frontmatter summary, and copies straight to clipboard.
- **Privacy & Secret Shield**: Automatically excludes `#private`, `#secret`, `#confidential` notes (including nested tags) and configured private folders, and redacts high-confidence secrets (Stripe keys, AWS keys, GitHub PATs, Anthropic/OpenAI keys, Slack tokens, JWTs, PEM private keys) before copy or export.
- **Saved Context Profiles & 1-Click `CLAUDE.md` / `CONTEXT.md` Export**: Define reusable scope profiles (seed notes, folders, tags, token budget, output path) and export a clean context file straight into your vault.
- **Vault Token Bloat Audit**: Scans your vault and lists the heaviest notes and embedded base64 image blobs wasting context tokens.
- **Native Obsidian Ergonomics**: Command Palette commands, Ribbon icon, and live Status Bar token preview for desktop and mobile (`isDesktopOnly: false`).

## Privacy & Offline Guarantee

- **Zero network requests**: ContextPack never calls any external API or server.
- **Zero telemetry**: Your notes, graph links, and compiled Markdown never leave your device.
- **100% Free & MIT**: Every feature is unlocked out of the box with no account, subscription, or license key.

## Commands

| Command | Description |
| --- | --- |
| `Open ContextPack preview & token breakdown` | Opens the interactive modal with Smart Pack / Quick 1-Hop switch, token budget chips, per-note breakdown, and copy/export actions |
| `Compile current note + 1-hop links (Copy to clipboard)` | Instantly compiles the active note + direct links (with Privacy Shield) and copies to clipboard |
| `Smart Pack with Token Budget (2-hop + backlinks)` | Opens Smart Pack directly for 2-hop + backlinks ranked by Unicode TF-IDF |
| `Export Saved Context Profile to CLAUDE.md / CONTEXT.md` | Exports your configured profile directly to a Markdown file in the vault |
| `Run Vault Token Bloat Audit` | Lists the heaviest notes and embedded base64 blobs across your vault |

## Installation

### From Obsidian Community Plugins (Recommended)
1. Open **Settings → Community plugins → Browse**.
2. Search for **ContextPack**, click **Install**, then **Enable**.

### Manual Install (or BRAT)
1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest GitHub Release](https://github.com/HiepLeHoaiNghia/obsidian-contextpack/releases/latest).
2. Copy them into `<your-vault>/.obsidian/plugins/contextpack/`.
3. Reload Obsidian and enable **ContextPack** under **Settings → Community plugins**.

## Development

```bash
pnpm install
npm test
npm run build
```

- `src/core/` — Pure TypeScript engines with zero Obsidian runtime dependency (unit-tested with Node's built-in test runner).
- `src/` — Thin Obsidian UI/adapter layer (`main.ts`, `settings-tab.ts`, `modals/`, `obsidian-adapter.ts`).

## License

MIT © [Hiep Le Hoai Nghia](https://github.com/HiepLeHoaiNghia). See [LICENSE](./LICENSE).
