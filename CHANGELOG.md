# Changelog
Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versioning: [SemVer 2.0.0](https://semver.org/).

## [Unreleased]
### Added
- **Several documents at once.** Opening a file no longer replaces the current one: each opens in its own tab (like Acrobat), with its own zoom, place, Undo history and unsaved changes. Opening a file that is already open just shows its tab. **Ctrl+W** closes a tab; closing a tab or the window asks about each document with unsaved work.
- **File menu** above the toolbar: Open, **Recently opened** (the last 10 files, opens on hover), Close, Save, **Save as** and a **Jump to the clicked spot on the page slider** switch. The old "Save a copy" button is gone from the toolbar; **Save as** replaces it and keeps you working in the new file.
- The document's name is shown in the middle of the top bar and in the window title, and follows the file you are looking at. A dot marks unsaved changes.
- **Ebooks:** EPUB, MOBI, AZW, AZW3 (KF8), FB2 and comic CBZ files open in a reader with a contents list, page or scroll layout, text size, a position slider, and light and dark colours. Vellum remembers where you stopped in each book. Ebooks are also offered when you double-click them (file associations) and in the Open dialog. Marks and the assistant are PDF-only for now.
- Reopening a document puts you back on the page where you left it.
- The page slider moves **one page** per click toward the click by default, so a stray click cannot throw you across the document. Drag the marker to travel far, or turn on "Jump to the clicked spot" in the File menu.
- The outline highlight follows the section you are reading as you scroll.

### Fixed
- **Listen reads ebooks.** The Listen panel was switched off whenever an ebook was open, and selecting text in a book did nothing. It now offers **This chapter**, **Selected text**, **From this chapter on** and **Whole book**, with saved audio for the whole book, and "Scroll along while reading" follows the sentence being read. Text you select in a book is also sent to the assistant as selection.
- **Listen jumped to the start of the book when reading selected text.** The reader now ties the selection and your position to the chapter that is on screen.
- **Each ebook keeps its own Pages or Scroll layout.** The choice was one shared setting, so changing it in one book changed every other open book. A book you have not opened before starts with the layout you used last.
- **File menu fits its frame.** The menu was wider than its box, so the highlight and shortcuts such as Ctrl+O spilled over the right edge. The box now grows to fit the menu.
- **Voice reading works in `tauri dev` again.** The speech data (`espeak-ng-data`) is now part of the project (`src-tauri/resources/espeak-ng-data`), so development builds, installers and `npm run stage:espeak` all find it with no extra step. 1.1.1 to 1.1.3 showed "speech data is missing" in development because they looked for it only in places a fresh checkout does not have.
- **Empty window layout.** With no document open, the page area stopped two-thirds of the way down and the status bar floated in the middle. The area and the status bar now always sit in their own rows.
- **The desktop app compiles again.** 1.1.1 failed to build with "cannot find type `OnceLock`" in the Piper voice code; the missing import is back.
- **Pinch to zoom on a Windows touchpad.** Put two fingers on the touchpad and spread them to zoom in, bring them together to zoom out. It used to need Ctrl held down. Windows' web view had pinch handling switched off, so a pinch never reached the page; the window now turns it on (`zoomHotkeysEnabled`) and Vellum cancels the web view's own page zoom so only the document zooms. A pinch follows your fingers; the Ctrl + wheel step is unchanged. Two-finger pinch also works on a touch screen, and **Ctrl+0** fits the page to the width. *Written against how Chromium reports pinches and tested with simulated events; not yet tried on a Windows touchpad.*
- A sample PDF used by the tests (`bookmarks-tagged.pdf`) was damaged by line-ending conversion (every line break had become CRLF, which corrupts compressed data), so the "text is present" test failed. The samples are regenerated and `.gitattributes` marks PDFs and other binaries so Git leaves them alone.
- **Piper in the installed app:** "Failed to initialize eSpeak-ng". The speech data (`espeak-ng-data`) is now shipped inside the installer and Vellum points the engine at it at start-up, ignoring any `PIPER_ESPEAKNG_DATA_DIRECTORY` in the environment. It worked in development only because the engine's built-in fallback path pointed into the developer's own build folder. A missing folder now gives a message saying where it looked. Build step: `npm run stage:espeak` (runs automatically from `tauri build`). *Not yet checked in a real Windows installer; see docs/ARCHITECTURE.md.*
- Saving no longer reloads the file: zoom stays where it was (it used to snap back to fit-width), your place stays, and **Undo still works after a save**, including for marks that were saved. Saving is written from a private copy of the original file made at the first save and deleted when the document closes.
- Changing zoom or the window size no longer jumps to the last outline entry you clicked: the view stays on what you were reading.
- Opening another PDF while the Pages panel is open now shows the new file's thumbnails.
- Listening: `Cannot read properties of undefined (reading 'text')` during playback. Only chunks that exist are fetched; the last chunk ends playback cleanly; late answers from an old queue can no longer touch a new one.
- Listening: **Pause** sometimes did nothing. A pause pressed while audio was loading, starting, or between sentences now always holds; Resume continues the same sentence without fetching it again; Next, Previous, Stop and changing the voice cancel outdated loads; the player's state follows the audio element.

### Tests
- Unit tests for the player's pause/resume and queue handling (they fail on the previous code), saving without losing history, recent files and remembered positions, page slider clicks, the outline's current section, and the speech-data lookup and session-copy Rust code.

### Added
- Full screen: a toolbar button and **F11**; **Esc** leaves it. In the desktop app this uses the window (new permissions `allow-set-fullscreen` and `allow-is-fullscreen`).
- Page and scroll keys: **Up** and **Down** scroll the document, with **Page Up**, **Page Down**, **Home** and **End**. They work wherever focus is on the page or toolbar, and stay out of the way while you type or use a panel.
- Right-click a highlight (or underline, or strikethrough) to open a menu with **Remove highlight**. Undo brings it back.
- The page number in the footer is now a box: type a number and press Enter to go there (it is clamped to the first and last page); Up and Down change page; Esc cancels.

### Changed
- Two-finger pinch on a touchpad zooms smoothly: the zoom follows how far you pinch instead of jumping by a fixed step per event. Ctrl + mouse wheel still zooms about 20% per notch.
- The footer is now three parts: marks and progress on the left, the page box in the middle, the version on the right.
- The footer version already comes from `src-tauri/tauri.conf.json` through the `app_version` command, so it follows every version bump with nothing else to update.
### Fixed
- Scanned PDFs (and any PDF with JPEG 2000, JBIG2 or ICC-profile images) showed white pages after the first few. Vellum did not give pdf.js its WASM decoders, so those images were dropped with only a console warning. The decoders are now copied with the other pdf.js files and used.
- A page whose bytes could not be read stayed white forever. It now shows what happened with **Try again**, and the other pages keep working.
- Reading part of a file never returns less than was asked for. `pdf_read_range` returns exactly those bytes or says why not, instead of silently cutting the request to fit.

### Changed
- PDF errors are now consistent: opening, reading the file, loading a page, drawing it, its text layer, and links/forms each say what failed. A file that fails to open shows the reason and **Try again** on the start screen. If part of an open file cannot be read, a banner offers **Try again**. Problems with text selection or links on a page show a small notice. Detail with file paths removed is kept for developers.
- The page-size and bookmark readers no longer hide errors; one bad page no longer stops the rest from getting their size.

### Tests
- A PDF compatibility suite: seven small sample files, a generated 4 MB file that needs many byte-range requests, failed and recovered reads, render failures, scroll virtualization, and Rust tests for byte ranges. See `docs/PDF-TESTING.md`.

### Added
- Saved search indexes: what the assistant reads from a file (and its embeddings, when an embedding model is active) is now saved in the app's cache folder, so the same file is not read and embedded again in another chat or after a restart. An index not used for 30 days is deleted; if the cache passes 1.5 GB, the least recently used ones are deleted first. This runs at start-up and after each save. Embeddings are only reused by the model that made them.
- Tools → **Search index cache** shows how many indexes are saved and how big they are, with a **Clear cache** button (it asks first). The indexes are made again when a file is next read.
- Agent guide: `docs/TOOLS.md` has a new decision guide, "Should the assistant get this feature?", with hard rules for what is never a tool, a checklist for what fits, a tool budget, and a list of features deliberately not exposed. `AGENTS.md` requires an exposure decision for every new feature.
- Piper voices now run inside Vellum. There is no Piper program to download or link any more: link or import a folder with a voice (the `.onnx` file and its `.onnx.json`) and Listen reads with it. Voices are still not included in the installer. Multi-speaker voices list their speakers.
- Saved chats: every conversation is saved on this computer as you go, and **New chat** starts another one instead of clearing the old one. The **Chats** list in the Assistant tab covers all documents: search by title or file name, rename, pin, delete one, or delete all. Opening a chat brings back its messages and its files. Chats are stored in the app's data folder, never inside a PDF.
- Delete chats automatically: Keep forever (the default), 7 days, 30 days, 90 days or 1 year, counted from the last time a chat was used. Pinned chats are kept. Choosing a shorter period says how many chats it will remove first. It also runs each time Vellum starts.
- Files in a chat: the chips above the message box list what the assistant can read. Add this document, files (PDF, text, pictures) or a whole folder. A chat keeps its own list, so after you open another PDF it can still answer about the first one. The assistant searches all of them together and cites other files like [report.pdf p. 12]; clicking opens that file at the page. Everything attached is read-only.
- Folders: up to 25 PDFs and 200 text files per folder are searched, and the assistant can list and read files inside it (new tools `list_files` and `read_file`). It cannot open anything outside what you attached.
- Pictures can be attached to a chat and are sent to models that can see pictures.
- When a chat can read files beyond the open document, any tool that writes a file asks "Let the assistant … ?" first.
- Unsaved changes: closing the window, or opening another file (which closes the current one, since Vellum holds one document at a time), asks "Save changes?" with Save, Save a copy, Don't save and Cancel. Dropping a file onto the window and opening a result from the Tools panel ask too.
- Every delete asks first, with Cancel as the default: annotations (button and Delete key), pages, outline entries (counting the sub-entries that go with them), contents links, color slots, redaction marks, saved audio, a saved signature, a model source and a cleared chat. Things Undo can bring back say so.
- Notes: hover a note to read it (a tooltip of up to 300 characters; longer notes say to double-click). Double-click a note, or press Edit under it, to change its text.
- Outline: **Build outline** reads the text and builds the table of contents for you. It uses the document's printed contents page when it has one (matching printed page numbers to real pages, even with a cover or front matter), and otherwise finds headings from type size, numbering ("1.2"), "Chapter …" and capitals, which also works on OCR'd scans. If a language model is active it can tidy the result. Undo brings the old outline back.
- Outline editor: add, rename, repoint to the page you are on, delete, indent, outdent, move up/down, and drag and drop entries (drop in the middle to nest). Each entry jumps to its page. Save writes it into the PDF; Save and Save a copy follow the usual choice between replacing the original and making a copy.
- **Link contents page** makes each line of the document's own printed contents page clickable. They work in the app at once, and Save writes them as real PDF links.
- Pages: drag thumbnails to reorder them.
- Search: a **Stop** button (or Esc) ends a long search. Matches found so far stay, and progress shows "Searching page N of M".
- Color picker: a built-in picker with HEX, RGB and HSL fields. The format you choose is remembered between sessions.
- Shapes, lines and arrows can be resized from eight handles, rotated (drag the round handle; it snaps near every 15°), and turned 90° from a small bar under the selection. Lines and arrows have draggable ends and a Flip button that reverses direction. Rotated shapes are saved rotated in the PDF.
- Text boxes: click a selected text box (or use Edit in the bar under it) to change its text. Picking a color, text size or line width in the toolbar changes the selected item too. A text size menu shows while the text tool is active or a text box is selected.
- Clicking empty page space or the gray background deselects the current item.
### Changed
- Save no longer makes a `.bak` copy. Ctrl+S still replaces the file safely (it writes a temporary file and swaps it in, so a failed save leaves your original untouched), but the old version is not kept; use Save a copy to keep it. `.bak` files made by earlier versions are left where they are. The unused `backup` argument was removed from `pdf_save_annotations`.
- The version now lives in `src-tauri/tauri.conf.json` (it was `Cargo.toml`, which had fallen behind at 0.1.0). `package.json`, `Cargo.toml` and `Cargo.lock` follow it through `npm run version:sync`. Agents bump it after every task (`AGENTS.md`, `docs/VERSIONING.md`).
- The Runtimes list no longer has a Piper line (`piper` in an existing settings file is ignored).
- Chats are no longer lost when you close the app or open another document. A chat no longer follows the document in the viewer; it follows the files in its list. The old "New chat" confirmation is gone because nothing is thrown away any more.
- Long chats send only the newest turns that fit the model's context; the saved chat keeps all of them.
- Pages you rotate, move, copy or delete now change the reader straight away (and the thumbnails, page numbers, search, outline and your marks follow). They are undoable with Undo and Redo, together with marks and the outline. Save and Save a copy write them into the PDF. The separate "Save as new file" step in the Pages tab is gone. Marks on a page move, copy or disappear with it.
- Color picker: the "Add color slot" button is gone. "Pick a new color" adds the color as a new slot, and the panel now says so.
- Text boxes and sticky notes are one-shot: after you finish typing, the Select tool comes back, and clicking outside a box only ends editing. Choose the tool again to add another.
### Fixed
- Choosing Vellum as the default PDF app and then opening a PDF started the app with no file. The installer now registers Vellum for `.pdf`, and the file you opened is opened in the window. If Vellum is already running, the file opens there (the window comes to the front) instead of starting a second copy. Unsaved changes are asked about first. Reinstall once so Windows picks up the registration.
- The app builds again: the Sanitize tool (Tools panel) was missing its code and stopped `npm run tauri dev` from compiling. Remove hidden data now works with all its checkboxes, and the report lists hidden layers it finds but cannot remove.
- The text of an outline entry you were editing was white on white in the dark theme; the color-picker fields had the same flaw. Inputs now sit on the panel color.
- Note text was the note's own yellow on a pale yellow box while you typed, so it could not be read. It is dark now.
- Highlight, underline and strikeout picked up the wrong part of the text and sometimes selected the rest of the page. The text layer was missing the scale variables pdf.js needs, so its text was the wrong size. Saved highlights are now one clean band per line.
- Sticky notes did nothing: the note box lost focus the moment it opened and closed itself.
- Shape resize handles were invisible and nearly impossible to hit. Thin shapes, lines and drawings now have a wider invisible outline to grab.
- Text boxes could not be edited after they were created.
- The Rust library is now named `vellum_lib`, which `main.rs` expects, so the app links again.
- Listen: the built-in Piper voice engine is now part of the normal build (`native-tts` is a default feature), so the app no longer says it was built without it. The first build is slower while it fetches ONNX Runtime and espeak-ng.
- Windows builds link the C runtime statically, so the app no longer aborts on start with "Debug Assertion Failed" (the voice engine and the rest of the app were using different C runtimes).
- Listen: the built-in voice now handles one sentence at a time. Overlapping requests (the player reads ahead) could garble the speech, repeating words, and crash the app with an access violation.

## [0.2.0] - 2026-11-04
### Added
- Hand tool: drag pages to pan. Right-click the first toolbar button to switch between Select and move and Drag pages (key P); the choice is remembered between sessions.
- Links in documents work: contents entries and other internal links go to their page; web and mail links open in the default app (http, https and mailto only).
- Colours: a colour picker, "Add color slot", and an all-colours popup. The toolbar shows the four latest colours; the order follows use and is remembered.
- Highlight tool: right-click it to choose its own colours (separate from pen colours), with a picker and slots.
### Fixed
- Select and move could not select text: the annotation and form layers covered the text layer. They now only catch the pointer where they have something to catch.

## [0.1.0] - 2026-11-03
### Added
- Viewer: virtualised multi-page scroll, zoom, fit width/page, text selection, page ruler, range-streamed file loading.
- Annotations: highlight, underline, strikeout, notes, text boxes, freehand, rectangle, ellipse, line, arrow, signature image; undo/redo; saved into the PDF with appearance streams.
- Forms: fill text, check, radio and choice fields.
- Pages: reorder, rotate, duplicate, delete, merge, split, extract.
- Assistant: Talk / Act / Hybrid modes, streaming chat, tool calling, RAG over the open PDF (BM25 plus optional embeddings).
- Models: Ollama, LM Studio, OpenAI-compatible servers, linked folders, imported (copied) models; GGUF via supervised llama-server; Piper voices.
- Listen: read selection, page or document aloud; speed and voice; whole-document audio cache with clear controls.
- Tools: sanitize, redaction (burned in), regex/PII search, document diff, scan cleanup with OCR, text export, optimize, linearize, PDF/A.
- Swiss-modernist UI with light and dark themes (dark is grey, not black).
