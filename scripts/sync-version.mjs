#!/usr/bin/env node
// Syncs the app version from its single source of truth, src-tauri/Cargo.toml,
// into package.json and src-tauri/tauri.conf.json.
//   node scripts/sync-version.mjs          write the version everywhere
//   node scripts/sync-version.mjs --check  exit 1 if anything is out of sync (CI)
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cargoPath = join(root, "src-tauri", "Cargo.toml");
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

const cargo = readFileSync(cargoPath, "utf8");
const pkgSection = cargo.split(/^\[(?!package\])/m)[0]; // text of [package] only
const m = pkgSection.match(/^version\s*=\s*"([^"]+)"/m);
if (!m) fail("Could not find version in src-tauri/Cargo.toml [package].");
const version = m[1];
if (!SEMVER.test(version)) fail(`"${version}" in Cargo.toml is not valid SemVer 2.0.0.`);

const check = process.argv.includes("--check");
const targets = [
  { file: join(root, "package.json"), label: "package.json" },
  { file: join(root, "src-tauri", "tauri.conf.json"), label: "src-tauri/tauri.conf.json" },
];

let drift = false;
for (const t of targets) {
  const raw = readFileSync(t.file, "utf8");
  const json = JSON.parse(raw);
  if (json.version === version) continue;
  drift = true;
  if (check) {
    console.error(`✗ ${t.label} is ${json.version}, Cargo.toml is ${version}`);
  } else {
    json.version = version;
    writeFileSync(t.file, JSON.stringify(json, null, 2) + "\n");
    console.log(`✓ ${t.label} → ${version}`);
  }
}

if (check && drift) fail("Versions are out of sync. Run `npm run version:sync`.");
if (!drift) console.log(`Versions in sync at ${version}`);

function fail(msg) {
  console.error(msg);
  process.exit(1);
}
