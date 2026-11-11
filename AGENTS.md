# AGENTS.md — start here

Vellum is a Tauri 2 desktop PDF app (Windows 11 first). React/TypeScript renders and extracts text with pdf.js; Rust does file streaming, PDF surgery, AI plumbing, TTS cache and tools.

## Read in this order
1. `docs/ARCHITECTURE.md` — layers, data flow, who owns what
2. `docs/VERSIONING.md` — **SemVer rules; do this on every release**
3. `docs/TOOLS.md` — adding or changing agent tools (checklist)
4. `docs/AI.md` — model sources, modes, RAG, TTS cache
5. `docs/DESIGN.md` — tokens and UI rules
6. `docs/GUIDE.md` — setup, commands, Windows notes
7. `CHANGELOG.md`, `docs/ROADMAP.md`

## Rules
- **Version source of truth: `src-tauri/Cargo.toml` `[package].version`** (SemVer 2.0.0). Never edit the version in `package.json` or `tauri.conf.json` by hand; run `npm run version:bump -- <patch|minor|major|x.y.z>` or `npm run version:sync`. CI runs `npm run version:check`.
- Every user-visible change adds a line under `## [Unreleased]` in `CHANGELOG.md`.
- Rust logic lives behind the `desktop` feature only at the edges. Keep pure logic testable with `cargo test --no-default-features`.
- Colours and sizes come from `src/styles/tokens.css`. No hard-coded colours in components.
- A tool exists in three places (Rust spec, handler, UI label). Follow `docs/TOOLS.md`.
- Destructive tools write a NEW file. Never overwrite the user's original without the one-time `.bak`.
- Copy: plain words, sentence case, active voice. Errors say what happened and what to do.

## Checks before you finish
```
npm run version:check && npx tsc --noEmit && npm test
cd src-tauri && cargo test --no-default-features
npm run build
```
## Known gaps
See `docs/ROADMAP.md`. The Tauri command glue (`src-tauri/src/commands`, `lib.rs::run`) was only type-checked against a stub in the original build environment; confirm with `npm run tauri:dev` on Windows.
