# AGENTS.md — start here

Vellum is a Tauri 2 desktop PDF app (Windows 11 first). React/TypeScript renders and extracts text with pdf.js; Rust does file streaming, PDF surgery, AI plumbing, TTS cache, the search-index cache and tools.

## Read in this order
1. `docs/ARCHITECTURE.md` — layers, data flow, who owns what
2. `docs/VERSIONING.md` — **SemVer rules; do this on every release**
3. `docs/TOOLS.md` — **before adding any feature, decide whether the assistant gets it as a tool** (decision guide), then the checklist for adding or changing agent tools
4. `docs/AI.md` — model sources, modes, RAG, TTS cache
5. `docs/DESIGN.md` — tokens and UI rules
6. `docs/GUIDE.md` — setup, commands, Windows notes
7. `CHANGELOG.md`, `docs/ROADMAP.md`

## Rules
- **Version source of truth: `src-tauri/tauri.conf.json` → `"version"`** (SemVer 2.0.0). `package.json`, `src-tauri/Cargo.toml` and the `vellum` entry in `Cargo.lock` are synced copies; never edit their versions by hand. Run `npm run version:sync` after a manual edit, or use `npm run version:bump -- <patch|minor|major|x.y.z>`. CI runs `npm run version:check`.
- **After EVERY task, increase the version number in `src-tauri/tauri.conf.json`** (`npm run version:bump -- patch` for a fix, copy or style change; `minor` for a new feature; `major` for a breaking change, see `docs/VERSIONING.md`), then run `npm run version:sync`. Do this once per finished task, even for a small one, and name the new version in your final message. Do not skip it because the change looks minor.
- Every user-visible change adds a line under `## [Unreleased]` in `CHANGELOG.md`.
- Rust logic lives behind the `desktop` feature only at the edges. Keep pure logic testable with `cargo test --no-default-features`.
- Colours and sizes come from `src/styles/tokens.css`. No hard-coded colours in components.
- A tool exists in three places (Rust spec, handler, UI label). Follow `docs/TOOLS.md`.
- **Every new user-facing feature gets an exposure decision.** Run the questions in `docs/TOOLS.md` → "Should the assistant get this feature?". If the answer is yes, add the tool in the same task. If it is no, add a line to "Deliberately not exposed" in that file with the reason. Do not leave it unanswered.
- Destructive tools write a NEW file. Only the user's own Save (Ctrl+S) replaces the original, atomically (temp file, then rename). Vellum makes no `.bak` or other backup copy.
- Anything that can be rebuilt (search indexes, and later similar data) goes in Tauri's cache folder (`app_cache_dir()`), never in `<data>`, and needs an age limit, a size limit and a clear button. See `docs/AI.md`.
- Copy: plain words, sentence case, active voice. Errors say what happened and what to do.

## Checks before you finish
```
npm run version:check && npx tsc --noEmit && npm test
cd src-tauri && cargo test --no-default-features
npm run build
```
## Known gaps
See `docs/ROADMAP.md`. The Tauri command glue (`src-tauri/src/commands`, `lib.rs::run`) was only type-checked against a stub in the original build environment; confirm with `npm run tauri:dev` on Windows.
