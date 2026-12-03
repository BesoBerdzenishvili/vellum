#!/usr/bin/env node
// Syncs the app version from its single source of truth, src-tauri/tauri.conf.json ("version"),
// into package.json, src-tauri/Cargo.toml ([package]) and the vellum entry in src-tauri/Cargo.lock.
//   node scripts/sync-version.mjs          write the version everywhere
//   node scripts/sync-version.mjs --check  exit 1 if anything is out of sync (CI)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const confPath = join(root, "src-tauri", "tauri.conf.json");
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

const version = JSON.parse(readFileSync(confPath, "utf8")).version;
if (typeof version !== "string") fail("Could not find \"version\" in src-tauri/tauri.conf.json.");
if (!SEMVER.test(version)) fail(`"${version}" in tauri.conf.json is not valid SemVer 2.0.0.`);

const check = process.argv.includes("--check");
let drift = false;

// package.json (JSON)
{
  const file = join(root, "package.json");
  const json = JSON.parse(readFileSync(file, "utf8"));
  if (json.version !== version) {
    drift = true;
    if (check) console.error(`✗ package.json is ${json.version}, tauri.conf.json is ${version}`);
    else { json.version = version; writeFileSync(file, JSON.stringify(json, null, 2) + "\n"); console.log(`✓ package.json → ${version}`); }
  }
}

// Cargo.toml: the first `version = "…"` after [package] only. Keeps the file's line endings.
{
  const file = join(root, "src-tauri", "Cargo.toml");
  const raw = readFileSync(file, "utf8");
  const re = /(\[package\][^\[]*?^version\s*=\s*")([^"]+)(")/m;
  const m = raw.match(re);
  if (!m) fail("Could not find version in src-tauri/Cargo.toml [package].");
  if (m[2] !== version) {
    drift = true;
    if (check) console.error(`✗ src-tauri/Cargo.toml is ${m[2]}, tauri.conf.json is ${version}`);
    else { writeFileSync(file, raw.replace(re, `$1${version}$3`)); console.log(`✓ src-tauri/Cargo.toml → ${version}`); }
  }
}

// Cargo.lock: the `vellum` package entry. Cargo would rewrite it on the next build; this keeps `--locked` builds working.
{
  const file = join(root, "src-tauri", "Cargo.lock");
  if (existsSync(file)) {
    const raw = readFileSync(file, "utf8");
    const re = /(name = "vellum"\r?\nversion = ")([^"]+)(")/;
    const m = raw.match(re);
    if (m && m[2] !== version) {
      drift = true;
      if (check) console.error(`✗ src-tauri/Cargo.lock is ${m[2]}, tauri.conf.json is ${version}`);
      else { writeFileSync(file, raw.replace(re, `$1${version}$3`)); console.log(`✓ src-tauri/Cargo.lock → ${version}`); }
    }
  }
}

if (check && drift) fail("Versions are out of sync. Run `npm run version:sync`.");
if (!drift) console.log(`Versions in sync at ${version}`);

function fail(msg) {
  console.error(msg);
  process.exit(1);
}
