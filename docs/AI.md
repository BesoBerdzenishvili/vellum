# AI: models, modes, RAG, speech

## Sources (Models tab)
| Source | How |
|---|---|
| Ollama / LM Studio / OpenAI-compatible | Connect by address; models listed from the server |
| Linked folder | Scanned in place (nothing copied). A folder with many models lists them all, grouped by kind |
| Copy a model in | Copied to `<data>/models` with `models://progress` |

Model kinds: language (`llm`), voice (`tts`), embedding. Selection lives in `Settings.active`.
GGUF files run through a supervised `llama-server` (`--jinja`, `--mmproj` for vision, `--embeddings`). Piper `.onnx` voices run inside Vellum (the `native-tts` build feature: ONNX Runtime + espeak-ng, no external program; the voice files are never bundled). Remote speech servers use `/audio/speech`.

## Modes
- **Talk:** no tools are sent; the model only answers.
- **Act:** tools on, terse prompt, do what was asked and confirm.
- **Hybrid:** tools on; the model decides to answer, act, or both.
Loop: up to 8 steps, tool results clipped to 12k chars; a text-form `<tool_call>` parser covers models without native tool calling.

## RAG
Per-file index: 1000-char chunks, 150 overlap. BM25 always; if an embedding model is active, scores are fused with reciprocal-rank fusion (meaning-based ranking is used only when every searched file was embedded by the same model). A chat searches all its files together. Answers cite `[p. N]` for the open document, `[name.pdf p. N]` for another file and `[notes.txt]` for a file without pages; the UI turns them into links (a link to another PDF opens it first). No cloud calls.

## Search-index cache
Each file's index (its chunks, and the embeddings when an embedding model is active) is saved in Tauri's cache folder, `app_cache_dir()/index/<fingerprint>.vidx` (on Windows, under `%LOCALAPPDATA%\<app id>`). Reading the same file again, in another chat or after a restart, loads it instead of reading and embedding the file. Code: `rag/store.rs`; `AppState::cached_index` is the one way to get an index (memory first, then disk).
- **It is only a cache.** Every file can be rebuilt, so anything may be deleted at any time. A missing or damaged file is simply built again.
- **Age limit:** an index not used for 30 days is deleted. "Used" is the file's modified time, which is set when it is saved and when it is loaded.
- **Size limit:** over 1.5 GB, the least recently used indexes are deleted until it fits. Limits are `MAX_AGE_DAYS` and `MAX_BYTES` in `rag/store.rs`.
- **When it runs:** at start-up and after each save.
- **Embeddings** are reused only by the model that made them. If the active embedding model changed (or none was active when it was saved) the file is built again; with no embedding model active, only keyword search is used.
- **Fingerprint** is `pdf_fingerprint` (size plus first and last 4 MB), so an edited file gets a new index and the old one ages out.
- **Manual clear:** Tools → **Search index cache** shows the size and has **Clear cache**. Indexes already in memory keep working until the app closes. `rag_drop` only frees memory.
- The assistant has no tool for clearing it (see `docs/TOOLS.md`, "Deliberately not exposed").

## Saved chats and files
- Every chat is saved on this computer (`<data>/chats/`). The Assistant tab has a **Chats** list across all documents: search, rename, pin, delete, delete all.
- **Delete chats automatically:** Keep forever (default), 7 days, 30 days, 90 days, 1 year. Counted from the last use; pinned chats are kept. Choosing a shorter period first says how many chats it would remove.
- **What a chat can read** is the list of chips above the message box: documents, text files (`txt md csv json html …`), pictures, folders. A new chat starts with the open document; once you send, the chat keeps its own list and opening another PDF does not change it.
- **Folders:** up to 25 PDFs (first 400 pages each) and 200 text files per folder are indexed; the assistant can also `list_files` and `read_file` inside the folder. It can never open a path outside what you attached.
- **Pictures** are sent with each message when the chosen model can see pictures (scaled to 1600 px); otherwise they are skipped with a note.
- **Long chats:** when the history is longer than the model's context, the oldest turns are left out of what is sent (the saved chat keeps everything).
- **Safety:** attached files are read-only. If a chat can read anything beyond the open document, each file-writing tool asks before it runs, because text inside a file could try to steer the assistant.

## Speech cache
This one is user content you may want to keep, so it stays under `<data>`, has no automatic limit, and is cleared by hand. Sentences are cached at `<data>/tts-cache/<docKey>/<sha256(engine+voice+text)>.wav`. Speed is applied at playback, so one render serves every speed. The Listen tab can render the whole document once and clear the cache per document or entirely.
