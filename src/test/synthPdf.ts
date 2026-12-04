// Builds a valid, non-linearized PDF 1.6 in memory: N pages, each with a text line and its own uncompressed grayscale
// image of random bytes. With 40 pages that is about 4 MB, so later pages lie far outside the first 256 KB and pdf.js
// needs many byte-range requests, like the large real-world PDF this suite was written for. Nothing is committed.
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SynthOptions { pages?: number; imageSide?: number; seed?: number }

export function buildLargePdf({ pages = 40, imageSide = 320, seed = 42 }: SynthOptions = {}): Uint8Array {
  const rand = rng(seed);
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let pos = 0;
  const push = (b: Uint8Array | string) => { const u = typeof b === "string" ? enc.encode(b) : b; chunks.push(u); pos += u.length; };
  const obj = (n: number, body: Uint8Array | string, dict?: string) => {
    offsets[n] = pos;
    if (dict !== undefined) { const len = (body as Uint8Array).length; push(`${n} 0 obj\n<< ${dict} /Length ${len} >>\nstream\n`); push(body); push("\nendstream\nendobj\n"); }
    else push(`${n} 0 obj\n${body}\nendobj\n`);
  };

  push("%PDF-1.6\n");
  push(Uint8Array.of(0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a)); // binary marker comment: raw bytes, not UTF-8, or every offset below shifts
  // 1 catalog, 2 page tree, 3 font, then every page and its contents together, then all the images at the tail,
  // so the page tree is cheap to read and the heavy data is far from the start, as in a scan
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  const kids = Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(" ");
  obj(2, `<< /Type /Pages /Count ${pages} /Kids [${kids}] >>`);
  obj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let i = 0; i < pages; i++) {
    const page = 4 + i * 2, content = page + 1;
    obj(page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R /Resources << /Font << /F1 3 0 R >> /XObject << /Im0 ${4 + pages * 2 + i} 0 R >> >> >>`);
    const text = enc.encode(`BT /F1 24 Tf 72 740 Td (Synth page ${i + 1}) Tj ET q 400 0 0 400 100 200 cm /Im0 Do Q`);
    obj(content, text, "");
  }
  for (let i = 0; i < pages; i++) {
    const px = new Uint8Array(imageSide * imageSide);
    for (let k = 0; k < px.length; k++) px[k] = (rand() * 256) | 0;
    obj(4 + pages * 2 + i, px, `/Type /XObject /Subtype /Image /Width ${imageSide} /Height ${imageSide} /ColorSpace /DeviceGray /BitsPerComponent 8`);
  }
  const count = 4 + pages * 3;
  const xref = pos;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) push(`${String(offsets[n]).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(pos);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
