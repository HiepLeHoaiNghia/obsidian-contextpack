# ContextPack for Obsidian

Compile your Obsidian notes and `[[wikilinks]]` into clean, token-budgeted Markdown context packs for AI coding agents and LLMs (Claude, ChatGPT, Cursor, Codex, Windsurf) — **100% local, zero cloud backend, zero telemetry**.

## Features

### Free Core (MIT License — Always Unlocked)
- **1-Click Compile Current Note + 1-Hop `[[wikilinks]]`**: Resolves `[[Note]]`, `[[Note|Alias]]`, `[[Note#Heading]]`, and `![[Embed]]`, strips noisy boilerplate and Obsidian comments, and preserves a compact YAML frontmatter summary.
- **Deterministic Token Estimator**: Fast cl100k / Claude-calibrated tokenizer showing total tokens, per-note breakdown, and 1-click Copy to Clipboard.
- **Native Obsidian Ergonomics**: Command Palette commands, Ribbon icon, and live Status Bar token preview for the active note.

### Pro Tier (Optional `$19` One-Time License via Polar.sh)
- **Token-Budget Multi-Hop Graph Packer**: Traverses outgoing `[[wikilinks]]` and incoming backlinks up to 2 hops (cycle-safe), scores notes by hop distance + local TF-IDF term overlap with the seed note, strips embedded base64 payloads, and packs maximum relevant context strictly `<= tokenBudget` (`4k`, `8k`, `16k`, `32k`, or custom).
- **Saved Context Profiles & 1-Click `CLAUDE.md` / `CONTEXT.md` Export**: Define named scope profiles (seed notes, folders, tags, budget, output path) and export a clean single Markdown context file directly into your vault.
- **Privacy & Secret Shield + Vault Token Bloat Audit**: Automatically excludes `#private` notes and configured private folders, redacts high-confidence secrets (Stripe keys, AWS keys, GitHub PATs, Anthropic/OpenAI keys, Slack tokens, JWTs, PEM private keys) before copy/export, and audits your vault for top token-heavy notes and embedded base64 blobs.

## Optional Payments

ContextPack's **Free Core** is 100% open-source under the MIT License and works fully offline without an account or payment.

An optional **ContextPack Pro** license (`$19` one-time payment, up to 3 devices) is available via [Polar.sh](https://buy.polar.sh/polar_cl_NJLl1USf2iuHngrKuc7MOSbRRT2tMJi1iKWss4IvAHf) to unlock the Pro features listed above.

- **Network Usage Disclosure**: ContextPack makes **zero** network requests in Free Core mode. When you choose to activate or validate a Pro license key, the plugin sends only the license key, public organization ID, and device label to Polar's public Customer Portal License Keys API (`https://api.polar.sh/v1/customer-portal/license-keys`).
- **Offline Grace**: Activated Pro licenses include a **7-day offline grace window** from the last successful validation so you can work offline without interruption.
- **Zero Telemetry / Zero Vault Uploads**: Your notes, graph links, and compiled Markdown never leave your machine.

## Commands

| Command | Tier | Description |
| --- | --- | --- |
| `Compile current note + 1-hop links (Copy to clipboard)` | Free | Instantly compiles the active note + direct links and copies to clipboard |
| `Open ContextPack preview & token breakdown` | Free / Pro | Opens the interactive preview modal with per-note token breakdown |
| `Smart Pack with Token Budget (2-hop + backlinks)` | Pro | Packs up to 2 hops + backlinks scored by TF-IDF within a strict token budget |
| `Export Saved Context Profile to CLAUDE.md / CONTEXT.md` | Pro | Exports your configured profile directly to a Markdown file in the vault |
| `Run Vault Token Bloat Audit` | Pro | Lists the heaviest notes and embedded base64 blobs across your vault |

## Development

```bash
npm install
npm test
npm run build
```

- `src/core/` — Pure TypeScript engines with zero Obsidian runtime dependency (fully unit-tested with Node's built-in test runner).
- `src/` — Thin Obsidian UI/adapter layer (`main.ts`, `settings-tab.ts`, `modals/`, `obsidian-adapter.ts`).

## License

MIT License — see [LICENSE](./LICENSE).
