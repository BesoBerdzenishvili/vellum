# Architecture

```
React 19 + TS (webview)                       Rust (src-tauri)
 ├ pdf.js: render, text layer, text extract    ├ commands/*  thin Tauri handlers
 ├ zustand stores (app, chat, find, jobs)      ├ pdf/        organize, merge, annotate (lopdf)
 ├ overlay SVG: annotations, redactions        ├ tools/      sanitize, optimize, redact, diff, scan, ocr
 ├ lib/flows: multi-step jobs                  ├ ai/         discovery, resolve, runtime, chat loop, embed
 └ lib/agentTools: UI-side agent tools         ├ rag/        BM25 + optional embeddings (RRF)
        ▲  invoke / events                     └ tts/        sentence split, engines, WAV cache
        └──────────────── bridge ──────────────┘
```

## Split of responsibility
- **pdf.js (webview):** drawing pages, selection, text positions, text extraction for RAG/export/search, rendering pages to JPEG for redaction and OCR.
- **Rust:** reading bytes by range (`pdf_read_range`) so big files never load whole; writing PDFs; all model/process management; the agent loop; caches.

## Data flows
- **Open from the OS:** the installer registers Vellum for `.pdf` (`bundle.fileAssociations` in tauri.conf.json), so "Open with" and the Windows default-app setting work. Explorer starts `vellum.exe "C:\\path\\file.pdf"`. `launch.rs` picks the existing `.pdf` arguments; `lib.rs::run` keeps them in `AppState.launch_files` and the webview takes them once with `take_launch_files` on start (a pull, so there is no race with the UI loading). If Vellum is already running, `tauri-plugin-single-instance` (registered first) forwards the new arguments to the running copy, which focuses its window and emits `app://open-files`; the webview opens the first file the same way as a dropped file (asks about unsaved changes). File associations are written by the installer, not by `tauri dev`.
- **Open:** `pdf_stat` + `pdf_read_range` feed a pdf.js `PDFDataRangeTransport`. Document key = `pdf_fingerprint`.
- **Text layer:** `PageView` mounts pdf.js's `TextLayer`. pdf.js's stylesheet defines `--total-scale-factor` and `--scale-round-*` only inside `.pdfViewer .page`, so `PageView` sets them on the text layer itself. Without them selection geometry is wrong (highlights miss line ends, drags select the whole page).
- **Annotation editing:** `src/lib/transform.ts` holds the pure geometry for move, resize (8 handles), rotate and line-end drags; `OverlayLayer` only wires pointer events to it. `rotation` on a shape is degrees clockwise about its rect centre; Rust draws it with a `cm` matrix. Text boxes and notes open their editor on pointer *release* (pressing would move focus and close it) and a click outside only ends editing.
- **Annotate/save:** UI holds `Annot[]` in the store; `pdf_save_annotations` writes real PDF annotations with appearance streams; form values set `/V` and NeedAppearances.
- **Chat:** `chat_send` starts a run. Rust streams SSE from an OpenAI-compatible endpoint and emits `ai://delta`, `ai://tool`, `ai://done`. Backend tools run in Rust; UI tools are requested with `ai://ui` and answered through `ui_tool_result`.
- **RAG:** webview extracts per-page text → `rag_index`; text files are read by Rust (`rag_index_file`). Indexes are kept in memory by file fingerprint and saved in Tauri's cache folder (`rag/store.rs`: removed after 30 days unused or, least recently used first, above 1.5 GB). `rag_status` says which are already built, loading saved ones into memory. `search_document` searches every file the chat can read at once (`rag::retrieve_multi` shares word statistics across files, so a small file is not drowned out by a big one).
- **Saved chats:** `src-tauri/src/chats.rs` stores one JSON file per chat in `<data>/chats/` (atomic write, ids restricted to letters, digits, `-` and `_` because they become file names). Nothing is ever written into a PDF. The webview (`src/store/chat.ts`) saves when a message is sent and when a reply finishes, and keeps images out of saved history. Auto-delete (`Settings.chatRetentionDays`, 0 = never) runs at start-up and when the setting changes; pinned chats are exempt.
- **Files in a chat:** each chat has a `context` list of references (document, text file, picture, folder), never copies. On send the webview reads what is not indexed yet and passes `sources` (what to search) and `grants` (what the read tools may open) to `chat_send`. `context.rs` holds the path check: both sides are resolved first, so `..` and links cannot leave an attached folder. Everything in it is read-only. When a chat can read beyond the open document, backend tools that write a file wait for the user's OK (`confirm_action`, answered in the webview).
- **Listen:** `tts_split` → `tts_chunk` (cache hit returns WAV bytes) → HTML audio at chosen speed. `tts_prerender` fills the cache with `tts://progress` events.
- **Scans/redaction:** webview renders pages to JPEG; Rust rebuilds a new PDF (redaction flattens pages; OCR adds an invisible text layer).

## Features (Cargo)
`desktop` (default): Tauri + dialog and single-instance plugins. `check-commands`: mock runtime for CI type-checks. `--no-default-features` builds the pure logic for tests.

## Events
`ai://delta|tool|ui|done`, `tts://progress`, `models://progress`, `rag://progress`, `app://open-files` (constants in `events.rs` and `lib/api.ts`).

## Browser preview
`src/lib/preview.ts` stands in for Rust when there is no Tauri shell, so `npm run dev` and screenshots work. Anything needing Rust rejects with a clear message.
