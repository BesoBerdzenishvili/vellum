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

## Saved chats and files
- Every chat is saved on this computer (`<data>/chats/`). The Assistant tab has a **Chats** list across all documents: search, rename, pin, delete, delete all.
- **Delete chats automatically:** Keep forever (default), 7 days, 30 days, 90 days, 1 year. Counted from the last use; pinned chats are kept. Choosing a shorter period first says how many chats it would remove.
- **What a chat can read** is the list of chips above the message box: documents, text files (`txt md csv json html …`), pictures, folders. A new chat starts with the open document; once you send, the chat keeps its own list and opening another PDF does not change it.
- **Folders:** up to 25 PDFs (first 400 pages each) and 200 text files per folder are indexed; the assistant can also `list_files` and `read_file` inside the folder. It can never open a path outside what you attached.
- **Pictures** are sent with each message when the chosen model can see pictures (scaled to 1600 px); otherwise they are skipped with a note.
- **Long chats:** when the history is longer than the model's context, the oldest turns are left out of what is sent (the saved chat keeps everything).
- **Safety:** attached files are read-only. If a chat can read anything beyond the open document, each file-writing tool asks before it runs, because text inside a file could try to steer the assistant.

## Speech cache
Sentences are cached at `<data>/tts-cache/<docKey>/<sha256(engine+voice+text)>.wav`. Speed is applied at playback, so one render serves every speed. The Listen tab can render the whole document once and clear the cache per document or entirely.
