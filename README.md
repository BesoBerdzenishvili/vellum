# Vellum

A local-first PDF app for Windows (Tauri 2, React, Rust). Read and mark up PDFs, ask questions about them, have them read aloud, and clean, redact, compare and optimise them. Models and voices run on your computer, and nothing is sent to the cloud.

## Features
- Read and annotate PDFs: highlight, underline, notes, text, drawing, shapes, signatures, form filling.
- Find text across a document (regex supported) and navigate by outline.
- **Assistant:** ask questions about the open document, or about files and folders you attach. Answers cite page numbers. Three modes: Talk, Act and Hybrid.
- **Listen:** read documents aloud with a local voice.
- **Tools:** redact (with presets for emails, phone numbers and more), sanitise, optimise, merge, split, compare, OCR and convert to PDF/A.
- Chats are saved on your computer, with optional auto-delete.

## Requirements
- Windows 11 (the installers target Windows; WebView2 is preinstalled on Windows 11)
- [Node.js](https://nodejs.org/) 20 or newer
- [Rust](https://rustup.rs/) with the MSVC toolchain (this also needs the Visual Studio C++ Build Tools)

Optional, for the Tools panel (Vellum finds them on your PATH, or you can set paths in Models → Runtimes):

```
winget install QPDF.QPDF
winget install ArtifexSoftware.GhostScript
winget install UB-Mannheim.TesseractOCR
```

## Run the app
Install dependencies once:

```
npm i
```

Start the desktop app in development mode (hot reload for the UI; the first Rust build takes a few minutes):

```
npm run tauri dev
```

Build installers (NSIS `.exe` and `.msi`):

```
npm run tauri build
```

The installers are written to `src-tauri/target/release/bundle/`.

Other commands:

| Command | What it does |
|---|---|
| `npm run dev` | UI-only preview in the browser (no Rust features) |
| `npm run tauri:dev-release` | Desktop app with an optimised build. Slower to compile; use it if the debug build aborts with "Debug Assertion Failed ... debug_heap.cpp" |
| `npm test` | Frontend tests |
| `cd src-tauri && cargo test --no-default-features` | Rust tests |
| `npm run version:bump -- <patch\|minor\|major>` | Bump the version (see `docs/VERSIONING.md`) |

## Add models (text and voice)
Open the right panel, go to **Models**, and add a source. Vellum lists the models each source offers; pick one as your active language model, voice or embedding model.

### Text models with Ollama
1. Install [Ollama](https://ollama.com/) and pull a model, for example `ollama pull llama3.1`. Pick a model that supports tool calling if you want the assistant to act on documents.
2. Make sure Ollama is running.
3. In Vellum, choose **Models → Connect Ollama or LM Studio**, select **Ollama**, keep the address `http://localhost:11434` and click **Connect**.

### Text models with LM Studio
1. Install [LM Studio](https://lmstudio.ai/) and download a model.
2. Load the model and start the local server (Developer tab → Start server).
3. In Vellum, choose **Models → Connect Ollama or LM Studio**, select **LM Studio**, keep the address `http://localhost:1234` and click **Connect**.

### Other OpenAI-compatible servers
Choose **Other** and enter the server address (default `http://localhost:8080`) and an API key if it needs one. This works for any server that speaks the OpenAI API, including remote speech servers that offer `/v1/audio/speech` (such as Kokoro-FastAPI).

### Model files from a folder
Link a folder of model files; Vellum scans it in place and copies nothing.
- `.gguf` language models run through `llama-server` from [llama.cpp](https://github.com/ggml-org/llama.cpp/releases). Download it and set its path in Models → Runtimes (or put it on your PATH).
- Vision models use a matching `mmproj` file; embedding models are supported too.

### Voices
Ollama and LM Studio serve text and embedding models, not voices. For read-aloud, use one of these:
- **Piper voices (recommended):** download Piper `.onnx` voices (each comes with a `.onnx.json` file), then link the folder in Models. They run inside Vellum, so there is nothing else to install. Voice files are not bundled with the app.
- **A speech server:** connect an OpenAI-compatible speech server through **Other** (see above).

In the Listen tab you can render a whole document once and replay it at any speed; rendered audio is cached per document.

## Privacy
Documents, chats, the speech cache and the assistant's saved search indexes stay on your computer. The assistant only talks to the model servers you connect, which normally run locally. Attached files are read-only, and tools that write files create a new file instead of overwriting your original. Only your own Save replaces a file, and it makes no backup copy, so use File → Save as (Ctrl+Shift+S) when you want to keep the old version. Search indexes are a cache in the app's cache folder: unused ones are deleted after 30 days, the oldest go first above 1.5 GB, and Tools → Search index cache clears them by hand.

## Documentation
Start with [`docs/GUIDE.md`](docs/GUIDE.md) for setup, shortcuts and usage.

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): layers and data flow
- [`docs/AI.md`](docs/AI.md): model sources, modes, document search, speech
- [`docs/TOOLS.md`](docs/TOOLS.md): adding or changing agent tools
- [`docs/DESIGN.md`](docs/DESIGN.md): design tokens and UI rules
- [`docs/VERSIONING.md`](docs/VERSIONING.md): version rules (single source: `src-tauri/tauri.conf.json`; every task bumps it)
- [`docs/ROADMAP.md`](docs/ROADMAP.md) and [`CHANGELOG.md`](CHANGELOG.md)

AI coding agents: read [`AGENTS.md`](AGENTS.md).
