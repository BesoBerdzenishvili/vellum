# PDF viewer testing

`npm test` runs these without a browser or Tauri. They use pdf.js's **Node build** (`pdfjs-dist/legacy`, same package and version as the app's) through the same loader the app uses (`openWithReader`: first chunk, then byte ranges). `@napi-rs/canvas`, which pdf.js installs as an optional dependency, draws the pages.

| Test file | Covers |
|---|---|
| `src/lib/pdfCompat.test.ts` | The corpus below, a ~4 MB generated PDF, failed and recovered reads, the missing-`wasmUrl` regression, API/worker version match |
| `src/lib/rangeLoader.test.ts` | Exact bytes, offsets, concurrency cap, retry, short reads, invalid requests, abort |
| `src/lib/pageRender.test.ts` | Canvas failure, text-layer failure, cancellation, stuck pages, `loadPage` |
| `src/lib/pdfErrors.test.ts` | Error kinds, path removal, diagnostics |
| `src/lib/virtualize.test.ts` | No scroll position leaves a blank page |
| `src-tauri/src/pdf/range.rs` | `pdf_read_range` returns exactly the bytes asked for or an error (`cargo test --no-default-features`) |

## The corpus
Small committed files in `src/test/fixtures`, listed in `manifest.json`. Each is opened with a 2 KB first chunk and 1 KB range chunks, so even a one-page file needs many range requests. For each file the suite loads every page one by one and all at once (answers arriving out of order), renders every page, checks that the expected text is present, and checks the extras the entry names.

| File | Stands for |
|---|---|
| `ordinary.pdf` | small, ordinary |
| `multipage.pdf` | multi-page |
| `hires-image.pdf` | high-resolution image (3000 x 3000, smooth so the file stays small) |
| `scanned-jpx.pdf` | scanned: PDF 1.6, a JPEG 2000 image per page with invisible text. Needs `wasmUrl` |
| `complex-text.pdf` | two columns, rotated text, several fonts |
| `forms-links.pdf` | form fields, URL link, internal link |
| `bookmarks-tagged.pdf` | outline, `StructTreeRoot`, `MarkInfo`, `Lang` |

The **large file that needs many range requests** is generated in the test (`src/test/synthPdf.ts`): 40 pages with random-byte images at the end of the file, about 4 MB, non-linearized. Nothing large is committed.

The 6.6 MB PDF from the original bug report is not in the repository (its licence is unknown and it was not available to the person who wrote these tests). `scanned-jpx.pdf` and the generated file reproduce its traits: PDF 1.6, not linearized, no syntax errors, selectable text over page images, many range requests.

## Add a PDF to the corpus
1. Keep it small: tens of KB. Strip or downsample images; for a size-dependent case, extend `synthPdf.ts` instead.
2. Only add a file you may redistribute, or one you made (`scripts/make-pdf-fixtures.py` makes the existing ones; add yours there if it is generated).
3. Copy it to `src/test/fixtures/`.
4. Add an entry to `manifest.json`: `file`, `pages`, `text` (a string that is on the **last** page), `features` (a label, for the test name). Optional: `painted: true` (every page must show something), `links` and `widgets` (counts), `outline` (top-level entries).
5. Run `npm test`. A new entry gets the load, concurrent load, render and text tests; the optional ones run when you set the fields.

## Keeping pdf.js in sync
The app imports `pdfjs-dist` (API) and `pdfjs-dist/build/pdf.worker.min.mjs?url` (worker) from the same package, so they upgrade together; pdf.js refuses to run on a version mismatch. `pdfCompat.test.ts` checks the API, the worker and `package.json` agree. When upgrading: run `npm test`, then open a scanned PDF in `npm run tauri:dev` on Windows, because the Node build does not exercise WebView2.

## Isolation notes
- pdf.js keeps its JPEG 2000 and JBIG2 decoders for the whole process, including the bytes of the `.wasm` file. A test that needs a "no `wasmUrl`" result therefore runs in a child process (`src/test/renderProbe.mjs`).
- `vite.config.ts` ignores one unhandled error, `Worker was terminated`, which pdf.js's in-process worker raises when a document that was waiting for unreadable bytes is closed.
