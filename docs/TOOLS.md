# Agent tools

One registry: `src-tauri/src/tools/mod.rs` → `specs()`. Each `ToolSpec` has name, description, JSON-schema parameters and a `side`.

- **Backend** tools run in Rust through `run_backend(name, args, &ToolContext)`; the UI can also call them with `run_tool`.
- **Frontend** tools need the live viewer. Rust forwards them on `ai://ui`; implement in `src/lib/agentTools.ts` (`handlers`).

## Should the assistant get this feature?
Do this for every new feature, before writing code. Answer in order and stop at the first hard "no".

**Hard no (never a tool):**
1. It changes settings, model sources, API keys, runtimes, paths the app may read, or anything about the assistant itself.
2. It deletes or overwrites something the user cannot get back: the original file, saved chats, caches, saved audio. (Writing a NEW file is fine.)
3. It only exists to operate the screen: zoom, theme, panel layout, colour pickers, drag handles, selection, undo/redo history.
4. It sends data off this computer, or opens arbitrary programs or addresses.

**Then check that it is a good fit. Expose it when at least three of these are true, including the first one:**
1. A user could plausibly ask for it in a chat sentence ("remove the metadata", "go to page 12", "merge these").
2. Its inputs fit a few plain JSON values: strings, numbers, booleans, short lists, page ranges. No drawing, no pointer positions, no pop-up choices.
3. Its result is short text, a number, a list, or a path to a new file. The model has to be able to read and verify the outcome.
4. It is read-only, or writes a new file next to the original (via `sibling_path`).
5. The user would otherwise do several clicks, or repeat it over many pages or files.
6. It is idempotent or cheap to repeat. If it runs long, it reports progress and can be cancelled.

**Choosing the shape:**
- Prefer one more parameter on an existing tool over a new tool. The registry is read by small local models on every request, so it has a budget: **keep it at about 30 tools**. Past that, merge tools or leave the rare ones out.
- `side`: `Backend` if it works from file paths alone, `Frontend` only if it needs the live viewer (selection, page text from pdf.js, the overlay).
- If it writes a file, it must work with the chat's confirmation step (`confirm_action`) unchanged.
- Write the description for the model: one sentence on what it does, one on when to use it, and say what it does not do. Name parameters in plain words and keep their schema as small as possible.
- Anything the model reads from a file is untrusted. A tool must not take actions on its own just because document text told it to.

**Record the decision.** Yes: follow "Add a tool" below. No: add a line to "Deliberately not exposed" with the rule that decided it, so the next agent does not ask again. Borderline: expose it as read-only first and note what is missing.

## Add a tool
1. Add a `ToolSpec` in `specs()` (clear description: the model reads it).
2. Backend: add a match arm in `run_backend`. Frontend: add a handler in `agentTools.ts`.
3. Write output to a NEW file via `sibling_path`; return `ToolResult { ok, message, output_path, details }`.
4. Add a Rust test (and a vitest if UI logic).
5. Add a label in `TOOL_LABEL` (`AskPanel.tsx`) and, if users should run it by hand, a control in `ToolsPanel.tsx`.
6. Document it here and in `CHANGELOG.md`.

## Current tools
Backend: search_document, list_files, read_file, sanitize_document, optimize_document, linearize_document, convert_to_pdfa, merge_documents, split_document, extract_pages, rotate_pages, delete_pages, compare_documents.
Frontend: get_document_info, get_page_text, find_text, go_to_page, highlight_matches, add_note, fill_form_field, mark_redactions, apply_redactions, ocr_document, export_document, read_aloud.

## Deliberately not exposed
| Feature | Why (rule above) |
|---|---|
| Save / Save as (Ctrl+S, Ctrl+Shift+S) | Overwrites the original; hard no 2. The assistant writes new files through its tools instead. |
| Model sources, active model, runtime paths | Hard no 1. |
| Delete chat, delete all chats, auto-delete setting | Hard no 2 and 1. |
| PDF load and render errors, Try again, diagnostics | Viewer plumbing for what the person sees on screen, not an action on the document. The assistant reads through its own tools. |
| Clear search-index cache, clear speech cache | Hard no 2. They are only rebuilt on demand, and the assistant has no reason to clear them. |
| Zoom, theme, panel and page-layout controls, colour pickers, drag-to-reorder pages | Hard no 3. (`go_to_page`, `rotate_pages` etc. cover the intent in words.) |
| Open link (`open_url`) | Hard no 4. The UI opens links; the model cannot. |
| Full screen (F11), arrow-key scrolling, pinch to zoom | Hard no 3. Window and viewing controls, not an action on the document. |
| Page box in the footer | Hard no 3. `go_to_page` already covers jumping to a page in words. |
| Remove a highlight (right-click menu) | Needs a pointer position on the page (fit 2), and Undo already covers it. The assistant adds highlights with `highlight_matches` and does not take them back. |
| Signature placement | Needs a drawn image and a pointer position (fit 2). |

## Reading files in a chat
`search_document` searches the open document and every file attached to the chat. `list_files` and `read_file` only work inside attached folders and files (`context::is_granted`). They are handled in `commands/ai.rs` because they need the chat's `sources` and `grants`, not in `run_backend`.

`confirm_action` is a webview handler that is not in the registry: Rust calls it before a backend tool that writes a file runs, when the chat can read files beyond the open document.

## Known limits
- Redaction flattens affected pages to images (original text removed; file grows).
- Sanitize is thorough on common carriers (metadata, XMP, comments, attachments, JS, form values, thumbnails); hidden layers (OCGs) are reported but their content is not removed but cannot promise removal of every possible hidden datum; the report lists what was found.
- Optimize builtin recompresses JPEG and prunes; Ghostscript is needed for font subsetting; qpdf for linearization; Ghostscript for PDF/A (not validated).
- OCR needs Tesseract; deskew is a projection-profile method (good for small tilts).
- Signatures are image placements, not certificate signatures.

## Links
`open_url` (Rust) opens only http, https and mailto links; see `tools/external.rs`.
| Tabs, File menu, Close, Open, Recently opened, remembered page, the page-slider click setting | Hard no 3. Window and navigation controls; opening files for the assistant is covered by attaching files to a chat. Opening a file would also read the person's disk (hard no 1). |
| Opening ebooks (EPUB, MOBI, AZW3, FB2, CBZ) | Hard no 3 for the reader itself. The assistant and search do not read ebooks yet; when they do, expose through `search_document` / `read_aloud`, not new tools. Listen reads ebooks from its panel; `read_aloud` stays PDF-only until the assistant can work with ebooks. |
| Session copy of the file for saving | Hard no 2: plumbing behind Save. |
| Touchpad and touch-screen pinch, Ctrl+0 (fit width) | Hard no 3. Viewing controls. |
