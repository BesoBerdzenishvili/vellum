// Child process for pdfCompat.test.ts: render page 1 of a PDF on pdf.js's Node build and print the share of non-white pixels.
// Usage: node renderProbe.mjs <pdf> <wasm|none>. A separate process is needed because pdf.js keeps its image decoders process-wide.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
const lib = await import(pathToFileURL(join(root, "legacy/build/pdf.mjs")).href);
lib.GlobalWorkerOptions.workerSrc = pathToFileURL(join(root, "legacy/build/pdf.worker.mjs")).href;
const [file, mode] = process.argv.slice(2);
const doc = await lib.getDocument({ data: new Uint8Array(readFileSync(file)), verbosity: 0, ...(mode === "wasm" ? { wasmUrl: join(root, "wasm") + "/" } : {}) }).promise;
const page = await doc.getPage(1);
const vp = page.getViewport({ scale: 0.4 });
const { canvas, context } = doc.canvasFactory.create(Math.ceil(vp.width), Math.ceil(vp.height));
await page.render({ canvasContext: context, canvas, viewport: vp }).promise;
const d = context.getImageData(0, 0, canvas.width, canvas.height).data;
let ink = 0;
for (let i = 0; i < d.length; i += 4) if (d[i] < 240 || d[i + 1] < 240 || d[i + 2] < 240) ink++;
console.log(JSON.stringify({ ink: ink / (d.length / 4) }));
process.exit(0);
