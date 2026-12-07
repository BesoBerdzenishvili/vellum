#!/usr/bin/env node
// Stages the eSpeak-ng speech data (phontab, phondata, phonindex, intonations, *_dict ...) into
// src-tauri/resources/espeak-ng-data so the installer ships it (tauri.conf.json -> bundle.resources).
//
// The built-in Piper voice engine needs this folder at run time. The files are generated while the espeak-rs-sys crate
// is compiled, inside Cargo's build folder; this script finds them there, building the app first if they are not there yet.
// Without it, installed builds fail with "Failed to initialize eSpeak-ng" (development works only because the compiled-in
// fallback path points into the developer's own build folder).
//
//   node scripts/stage-espeak.mjs           stage (does nothing if already staged)
//   node scripts/stage-espeak.mjs --force   replace what is staged
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tauriDir = join(root, "src-tauri");
const dest = join(tauriDir, "resources", "espeak-ng-data");
const REQUIRED = ["phontab", "phondata", "phonindex", "intonations"];
const complete = (d) => REQUIRED.every((f) => existsSync(join(d, f))) && existsSync(join(d, "lang"));

if (!process.argv.includes("--force") && complete(dest)) {
  console.log("espeak-ng data already staged:", dest);
  process.exit(0);
}

function find() {
  const found = [];
  for (const profile of ["release", "debug"]) {
    const build = join(tauriDir, "target", profile, "build");
    if (!existsSync(build)) continue;
    for (const d of readdirSync(build)) {
      if (!d.startsWith("espeak-rs-sys-")) continue;
      for (const sub of [["out", "share"], ["out", "build"]]) {
        const c = join(build, d, ...sub, "espeak-ng-data");
        if (complete(c)) found.push({ c, t: statSync(c).mtimeMs });
      }
    }
  }
  found.sort((a, b) => b.t - a.t);
  return found[0]?.c ?? null;
}

let src = find();
if (!src) {
  console.log("espeak-ng data not built yet; building the app once (release) to generate it ...");
  // tauri-build needs the resource folder to exist while the app compiles.
  mkdirSync(dest, { recursive: true });
  writeFileSync(join(dest, ".gitkeep"), "");
  const r = spawnSync("cargo", ["build", "--release", "--manifest-path", join(tauriDir, "Cargo.toml")], { stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) { console.error("cargo build failed; cannot stage the espeak-ng data."); process.exit(r.status ?? 1); }
  src = find();
}
if (!src) {
  console.error("Could not find the generated espeak-ng-data under src-tauri/target/*/build/espeak-rs-sys-*/out. Is the native-tts feature enabled?");
  process.exit(1);
}
rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
cpSync(src, dest, { recursive: true });
writeFileSync(join(dest, ".gitkeep"), "");
if (!complete(dest)) { console.error("The staged espeak-ng data is incomplete:", dest); process.exit(1); }
console.log("espeak-ng data staged from", src);
