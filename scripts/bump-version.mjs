#!/usr/bin/env node
// Usage: npm run version:bump -- <patch|minor|major|X.Y.Z[-pre]>
// Edits src-tauri/Cargo.toml (source of truth), then syncs everything else.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cargoPath = join(root, "src-tauri", "Cargo.toml");
const arg = process.argv[2];
if (!arg) {
  console.error("Usage: version:bump <patch|minor|major|X.Y.Z[-pre]>");
  process.exit(1);
}

const cargo = readFileSync(cargoPath, "utf8");
const m = cargo.match(/^version\s*=\s*"(\d+)\.(\d+)\.(\d+)([^"]*)"/m);
if (!m) {
  console.error("Could not read current version from Cargo.toml");
  process.exit(1);
}
let [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
let next;
if (arg === "major") next = `${maj + 1}.0.0`;
else if (arg === "minor") next = `${maj}.${min + 1}.0`;
else if (arg === "patch") next = `${maj}.${min}.${pat + 1}`;
else if (/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(arg)) next = arg;
else {
  console.error(`"${arg}" is not patch, minor, major or a SemVer string.`);
  process.exit(1);
}

writeFileSync(cargoPath, cargo.replace(/^version\s*=\s*"[^"]+"/m, `version = "${next}"`));
console.log(`Cargo.toml: ${m[1]}.${m[2]}.${m[3]}${m[4]} → ${next}`);
const r = spawnSync(process.execPath, [join(root, "scripts", "sync-version.mjs")], { stdio: "inherit" });
console.log("\nNext: add a CHANGELOG.md entry under this version, and commit Cargo.lock.");
process.exit(r.status ?? 0);
