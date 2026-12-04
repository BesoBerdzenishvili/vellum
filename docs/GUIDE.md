# Guide

## Windows 11 setup
1. Install Rust (rustup, MSVC toolchain), Node 20+, and WebView2 (preinstalled on Windows 11).
2. `npm install`, then `npm run tauri:dev`.
3. Optional tools (winget): `winget install QPDF.QPDF`, `winget install ArtifexSoftware.GhostScript`, `winget install UB-Mannheim.TesseractOCR`. Vellum finds them on PATH; otherwise set paths in Models → Runtimes.
4. Models: install Ollama or LM Studio and connect it, or link a folder of `.gguf` / Piper `.onnx` files (`.gguf` needs `llama-server`; Piper voices run inside Vellum with nothing extra to install).

## Commands
`npm run dev` browser preview · `npm run tauri:dev` desktop · `npm run tauri:dev-release` desktop with an optimised (release) build, slower to compile; use it if the debug build aborts with "Debug Assertion Failed ... debug_heap.cpp" on Windows (C runtime mismatch in the native voice engine, under investigation) · `npm run tauri:build` installers · `npm test` · `cd src-tauri && cargo test --no-default-features` · `npm run version:*` (see VERSIONING.md).

## Making Vellum your PDF app
Install with `npm run tauri:build` (NSIS or MSI). The installer registers Vellum for `.pdf`. Then right-click a PDF → Open with → Choose another app → Vellum → Always (or Settings → Apps → Default apps). Opening a PDF then starts Vellum on that file; if Vellum is already open, the file opens in the running window. `npm run tauri:dev` does not register anything, but you can test with `npm run tauri:dev -- -- path\\to\\file.pdf`. If Vellum was installed before this was added, reinstall once so Windows learns about it.

## Using it
Open (Ctrl+O), mark up with the toolbar (keys V select, P drag pages, H U S N T D R E L A G X). Right-click the first button to pick Select or Drag; right-click Highlight to pick its colours, save with Ctrl+S (this replaces the file and keeps no backup) or Ctrl+Shift+S for a copy. Ctrl+F opens Find (regex supported). F11 toggles full screen. Up, Down, Page Up, Page Down, Home and End scroll; pinch on a touchpad or Ctrl+wheel zooms; type a page number in the footer and press Enter to jump. Right-click a highlight to remove it. Right panel: Assistant, Listen, Tools, Models. Chats are saved automatically (Chats button in the Assistant tab); add files or a folder under the message box to let a chat read them. What the assistant reads is remembered in a cache so the same file is not read twice; Tools → Search index cache shows its size and clears it.
