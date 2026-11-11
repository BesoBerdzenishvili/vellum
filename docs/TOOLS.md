# Agent tools

One registry: `src-tauri/src/tools/mod.rs` → `specs()`. Each `ToolSpec` has name, description, JSON-schema parameters and a `side`.

- **Backend** tools run in Rust through `run_backend(name, args, &ToolContext)`; the UI can also call them with `run_tool`.
- **Frontend** tools need the live viewer. Rust forwards them on `ai://ui`; implement in `src/lib/agentTools.ts` (`handlers`).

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
