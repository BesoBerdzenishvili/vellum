#!/usr/bin/env node
// Usage: npm run version:bump -- <patch|minor|major|X.Y.Z[-pre]>
// Edits src-tauri/tauri.conf.json (source of truth), then syncs everything else.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const confPath = join(root, "src-tauri", "tauri.conf.json");
const arg = process.argv[2];
if (!arg) {
  console.error("Usage: version:bump <patch|minor|major|X.Y.Z[-pre]>");
  process.exit(1);
}

const raw = readFileSync(confPath, "utf8");
const conf = JSON.parse(raw);
const m = String(conf.version).match(/^(\d+)\.(\d+)\.(\d+)(.*)$/);
if (!m) {
  console.error("Could not read current version from src-tauri/tauri.conf.json");
  process.exit(1);
}
const [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
let next;
if (arg === "major") next = `${maj + 1}.0.0`;
else if (arg === "minor") next = `${maj}.${min + 1}.0`;
else if (arg === "patch") next = `${maj}.${min}.${pat + 1}`;
else if (/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(arg)) next = arg;
else {
  console.error(`"${arg}" is not patch, minor, major or a SemVer string.`);
  process.exit(1);
}

// Replace only the "version" value so the rest of the file's formatting stays as it is.
writeFileSync(confPath, raw.replace(/("version"\s*:\s*")[^"]+(")/, `$1${next}$2`));
console.log(`tauri.conf.json: ${conf.version} → ${next}`);
const r = spawnSync(process.execPath, [join(root, "scripts", "sync-version.mjs")], { stdio: "inherit" });
console.log("\nNext: add a CHANGELOG.md entry under this version.");
process.exit(r.status ?? 0);
