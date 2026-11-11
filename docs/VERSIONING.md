# Versioning (SemVer 2.0.0)

**Single source of truth:** `src-tauri/Cargo.toml` → `[package].version`.
`package.json` and `src-tauri/tauri.conf.json` are generated copies. The UI shows the version from Rust (`app_version` command, `env!("CARGO_PKG_VERSION")`).

## Commands
| Command | Does |
|---|---|
| `npm run version:sync` | Copy the Cargo version into package.json and tauri.conf.json (runs automatically before dev/build) |
| `npm run version:check` | Exit 1 if the three disagree or the version is not valid SemVer. Run in CI |
| `npm run version:bump -- patch\|minor\|major\|x.y.z[-pre]` | Edit Cargo.toml, then sync |

## When to bump
- **MAJOR** — breaking change to saved settings, the tool/command contract, or file output people depend on.
- **MINOR** — new feature, tool, or command, backward compatible.
- **PATCH** — bug fix, copy or style change, dependency update.
- Pre-release: `0.2.0-beta.1`. Build metadata (`+sha`) is allowed but ignored for precedence.
- While `0.y.z`, minor bumps may carry breaking changes; say so in the changelog.

## Release steps
1. Move `[Unreleased]` entries in `CHANGELOG.md` under a new `## [x.y.z] - date`.
2. `npm run version:bump -- <level>`; commit `chore: release vX.Y.Z`.
3. `npm run version:check`, tests, `npm run tauri:build`.
4. Tag `vX.Y.Z`. Windows installers (NSIS, MSI) take the version from tauri.conf.json.
