#!/usr/bin/env node
// Copies pdf.js runtime assets (CJK cMaps, standard fonts, ICC profiles, WASM decoders for JPEG 2000 / JBIG2 / ICC) into public/pdfjs so the packaged
// app renders every document offline. Runs automatically before `dev` and `build`.
import { cpSync, mkdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules", "pdfjs-dist");
const dest = join(root, "public", "pdfjs");
if (!existsSync(src)) {
  console.error("pdfjs-dist is not installed. Run `npm install` first.");
  process.exit(1);
}
mkdirSync(dest, { recursive: true });
for (const dir of ["cmaps", "standard_fonts", "iccs", "wasm"]) cpSync(join(src, dir), join(dest, dir), { recursive: true });
console.log("pdf.js assets copied to public/pdfjs");
