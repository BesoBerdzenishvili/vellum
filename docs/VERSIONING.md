# Versioning (SemVer 2.0.0)

**Single source of truth:** `src-tauri/tauri.conf.json` → `"version"`.
`package.json`, `src-tauri/Cargo.toml` (`[package].version`) and the `vellum` entry in `src-tauri/Cargo.lock` are generated copies. The UI shows the version from Rust (`app_version` command, which reads Tauri's package info, i.e. tauri.conf.json). Windows installers (NSIS, MSI) use it too.

## Every task bumps the version
**After each finished task (bug fix, feature, refactor, copy change) an agent must increase `"version"` in `src-tauri/tauri.conf.json`**, then run `npm run version:sync` (the bump command does both). Pick the level with the rules below, add the matching `CHANGELOG.md` entry, and name the new version when reporting back. One bump per task; do not bump twice for the same task.

## Commands
| Command | Does |
|---|---|
| `npm run version:sync` | Copy the tauri.conf.json version into package.json, Cargo.toml and Cargo.lock |
| `npm run version:check` | Exit 1 if the four disagree or the version is not valid SemVer. Run in CI |
| `npm run version:bump -- patch\|minor\|major\|x.y.z[-pre]` | Edit tauri.conf.json, then sync |

## When to bump
- **MAJOR** — breaking change to saved settings, the tool/command contract, or file output people depend on.
- **MINOR** — new feature, tool, or command, backward compatible.
- **PATCH** — bug fix, copy or style change, dependency update.
- Pre-release: `0.2.0-beta.1`. Build metadata (`+sha`) is allowed but ignored for precedence.
- While `0.y.z`, minor bumps may carry breaking changes; say so in the changelog.

## Release steps
1. Move `[Unreleased]` entries in `CHANGELOG.md` under a new `## [x.y.z] - date`.
2. `npm run version:bump -- <level>` (skip if the task already bumped it); commit `chore: release vX.Y.Z`.
3. `npm run version:check`, tests, `npm run tauri:build`.
4. Tag `vX.Y.Z`. 
