//! Chat (Talk / Act / Hybrid), the agent → webview tool bridge, and per-document retrieval.
use super::{Rt, TauriEmitter};
use crate::ai::chat::{self, AgentRun, DocContext, Mode, ToolExecutor};
use crate::ai::{embed, resolve};
use crate::context;
use crate::error::{AppError, AppResult};
use crate::events::{names, Emitter};
use crate::rag::{retrieve_multi, store, DocIndex, Hit};
use crate::state::AppState;
use crate::tools::{self, Side, ToolContext};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};
use tokio::sync::oneshot;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatArgs {
    pub run_id: String,
    pub mode: Mode,
    /// Conversation so far (user / assistant / tool messages), without the system prompt.
    pub messages: Vec<Value>,
    pub doc: DocContext,
    pub doc_key: Option<String>,
    /// Indexed files this chat may search: the open document if it is attached, other attached files, files of attached folders.
    #[serde(default)]
    pub sources: Vec<SourceRef>,
    /// Attached files and folders. The read tools refuse any path outside them.
    #[serde(default)]
    pub grants: Vec<String>,
}

/// A searchable file: the key it was indexed under, and the name shown in citations.
#[derive(Deserialize, Clone, Debug)]
pub struct SourceRef {
    pub key: String,
    pub name: String,
}

/// One answer from the active language model, with no tools. The outline builder uses it to remove false entries.
#[tauri::command]
pub async fn ai_complete(state: State<'_, AppState>, system: String, prompt: String) -> AppResult<String> {
    let settings = state.settings();
    let model_id = settings.active.llm.clone().ok_or_else(|| AppError::Unavailable("Choose a language model first (Models menu).".into()))?;
    let endpoint = resolve::resolve_llm(&settings, &state.data_dir, &state.llama, &model_id, false).await?;
    chat::complete(&endpoint, &system, &prompt).await
}

#[tauri::command]
pub fn chat_cancel(state: State<'_, AppState>, run_id: String) {
    state.cancel_run(&run_id);
}

/// Starts a chat run and returns immediately. Progress arrives as `ai://delta`, `ai://tool`,
/// `ai://ui` and finally `ai://done` events carrying the run id.
#[tauri::command]
pub async fn chat_send(app: AppHandle<Rt>, state: State<'_, AppState>, args: ChatArgs) -> AppResult<()> {
    let cancel = state.register_run(&args.run_id);
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let emitter = TauriEmitter(handle.clone());
        let run_id = args.run_id.clone();
        let outcome = run_chat(&handle, args, cancel).await;
        let payload = match outcome {
            Ok(messages) => json!({ "runId": run_id, "messages": messages }),
            Err(AppError::Cancelled) => json!({ "runId": run_id, "cancelled": true }),
            Err(e) => json!({ "runId": run_id, "error": e.to_string() }),
        };
        emitter.emit(names::AI_DONE, payload);
        handle.state::<AppState>().finish_run(&run_id);
    });
    Ok(())
}

async fn run_chat(app: &AppHandle<Rt>, args: ChatArgs, cancel: Arc<AtomicBool>) -> AppResult<Vec<Value>> {
    let state = app.state::<AppState>();
    let settings = state.settings();
    let model_id = settings.active.llm.clone().ok_or_else(|| AppError::Unavailable("Choose a language model first (Models menu).".into()))?;
    let endpoint = resolve::resolve_llm(&settings, &state.data_dir, &state.llama, &model_id, false).await?;

    let mut messages = vec![json!({ "role": "system", "content": chat::system_prompt(args.mode, &args.doc) })];
    let sources = effective_sources(&args.sources, args.doc_key.as_deref(), args.doc.name.as_deref());
    if args.mode != Mode::Act {
        if let Some(excerpts) = retrieve_for(app, &sources, args.doc_key.as_deref(), &args.messages).await {
            messages.push(json!({ "role": "system", "content": excerpts }));
        }
    }
    let extra_access = args.grants.iter().any(|g| Some(g.as_str()) != args.doc.path.as_deref());
    messages.extend(args.messages);

    let executor = AppExecutor {
        app: app.clone(),
        run_id: args.run_id.clone(),
        ctx: ToolContext { settings: settings.clone(), doc_path: args.doc.path.clone() },
        doc_key: args.doc_key.clone(),
        sources,
        grants: args.grants.clone(),
        extra_access,
        cancel: cancel.clone(),
    };
    chat::run(AgentRun {
        run_id: args.run_id,
        endpoint,
        mode: args.mode,
        messages,
        cancel,
        emitter: Arc::new(TauriEmitter(app.clone())),
        executor: &executor,
        max_steps: 8,
    })
    .await
}

fn last_user_text(messages: &[Value]) -> Option<String> {
    messages.iter().rev().find(|m| m["role"] == "user").and_then(|m| match &m["content"] {
        Value::String(s) => Some(s.clone()),
        Value::Array(parts) => Some(parts.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join(" ")),
        _ => None,
    })
}

async fn query_vector(app: &AppHandle<Rt>, text: &str) -> Option<Vec<f32>> {
    let state = app.state::<AppState>();
    let settings = state.settings();
    let id = settings.active.embedding.clone()?;
    let ep = resolve::resolve_llm(&settings, &state.data_dir, &state.llama, &id, true).await.ok()?;
    embed::embed(&ep.base_url, ep.api_key.as_deref(), &ep.model, &[text.to_string()]).await.ok()?.into_iter().next()
}

/// Older callers send only the open document's key. Treat that as one source.
fn effective_sources(sources: &[SourceRef], doc_key: Option<&str>, doc_name: Option<&str>) -> Vec<SourceRef> {
    if !sources.is_empty() {
        return sources.to_vec();
    }
    doc_key.map(|k| vec![SourceRef { key: k.to_string(), name: doc_name.unwrap_or("document").to_string() }]).unwrap_or_default()
}

/// The indexes of the sources that have been read so far, labelled for citations. The open document gets an empty label, so it is cited as [p. N].
fn search_parts(state: &AppState, sources: &[SourceRef], open_key: Option<&str>) -> Vec<(String, Arc<DocIndex>)> {
    let Ok(map) = state.indexes.lock() else { return vec![] };
    let mut seen = HashSet::new();
    let mut out = vec![];
    for s in sources {
        if !seen.insert(s.key.clone()) {
            continue;
        }
        if let Some(ix) = map.get(&s.key) {
            let label = if Some(s.key.as_str()) == open_key { String::new() } else { s.name.clone() };
            out.push((label, ix.clone()));
        }
    }
    out
}

async fn search_hits(app: &AppHandle<Rt>, parts: &[(String, Arc<DocIndex>)], query: &str, k: usize) -> Vec<Hit> {
    let qv = if parts.iter().any(|(_, ix)| ix.vectors.is_some()) { query_vector(app, query).await } else { None };
    let refs: Vec<(&str, &DocIndex)> = parts.iter().map(|(l, ix)| (l.as_str(), &**ix)).collect();
    let mut hits = retrieve_multi(&refs, query, qv.as_deref(), k);
    for h in &mut hits {
        if h.source.as_deref() == Some("") {
            h.source = None;
        }
    }
    hits
}

fn format_hits(hits: &[Hit]) -> String {
    let mut s = String::from("Excerpts from the open document and the files attached to this chat, most relevant first. Cite each one with the tag shown before it.\n");
    for h in hits {
        let tag = match (&h.source, h.page) {
            (None, 0) => "[excerpt]".to_string(),
            (None, p) => format!("[p. {p}]"),
            (Some(n), 0) => format!("[{n}]"),
            (Some(n), p) => format!("[{n} p. {p}]"),
        };
        s.push_str(&format!("\n{tag} {}\n", h.text));
    }
    s
}

async fn retrieve_for(app: &AppHandle<Rt>, sources: &[SourceRef], open_key: Option<&str>, messages: &[Value]) -> Option<String> {
    let query = last_user_text(messages)?;
    let parts = search_parts(&app.state::<AppState>(), sources, open_key);
    if parts.is_empty() {
        return None;
    }
    let hits = search_hits(app, &parts, &query, 6).await;
    (!hits.is_empty()).then(|| format_hits(&hits))
}

struct AppExecutor {
    app: AppHandle<Rt>,
    run_id: String,
    ctx: ToolContext,
    doc_key: Option<String>,
    sources: Vec<SourceRef>,
    grants: Vec<String>,
    /// True when the chat can read files beyond the open document. File-writing tools then ask first.
    extra_access: bool,
    cancel: Arc<AtomicBool>,
}

impl ToolExecutor for AppExecutor {
    fn execute<'a>(&'a self, name: &'a str, args: Value) -> Pin<Box<dyn Future<Output = AppResult<Value>> + Send + 'a>> {
        Box::pin(async move {
            match tools::side_of(name) {
                None => Err(AppError::msg(format!("Unknown tool: {name}"))),
                Some(Side::Backend) if name == "search_document" => self.search(args).await,
                Some(Side::Backend) if name == "list_files" => {
                    let (grants, folder, filter) = (self.grants.clone(), args["folder"].as_str().map(String::from), args["match"].as_str().map(String::from));
                    tokio::task::spawn_blocking(move || context::list_files_tool(&grants, folder.as_deref(), filter.as_deref())).await?
                }
                Some(Side::Backend) if name == "read_file" => {
                    let path = args["path"].as_str().ok_or_else(|| AppError::msg("path is required."))?.to_string();
                    let offset = args["offset"].as_u64().unwrap_or(0) as usize;
                    let grants = self.grants.clone();
                    tokio::task::spawn_blocking(move || context::read_file_tool(&grants, &path, offset)).await?
                }
                Some(Side::Backend) => {
                    self.confirm_if_needed(name, &args).await?;
                    tools::run_backend(name, args, &self.ctx).await
                }
                Some(Side::Frontend) => self.ask_webview(name, args).await,
            }
        })
    }
}

impl AppExecutor {
    async fn search(&self, args: Value) -> AppResult<Value> {
        let query = args["query"].as_str().ok_or_else(|| AppError::msg("query is required."))?;
        let k = args["k"].as_u64().unwrap_or(6).clamp(1, 12) as usize;
        if self.sources.is_empty() {
            return Err(AppError::msg("Nothing is attached to this chat. Ask the user to attach a document, file or folder with the Add button under the chat box."));
        }
        let parts = search_parts(&self.app.state::<AppState>(), &self.sources, self.doc_key.as_deref());
        if parts.is_empty() {
            return Err(AppError::msg("The attached files have not been read yet. Try again in a moment."));
        }
        let results = search_hits(&self.app, &parts, query, k).await;
        Ok(json!({ "ok": true, "results": results }))
    }

    /// When the chat can read beyond the open document, a tool that writes a file waits for the user's OK.
    async fn confirm_if_needed(&self, name: &str, args: &Value) -> AppResult<()> {
        if !self.extra_access || name == "compare_documents" {
            return Ok(());
        }
        let reply = self.ask_webview("confirm_action", json!({ "tool": name, "args": args })).await?;
        if reply["allowed"].as_bool() == Some(true) {
            Ok(())
        } else {
            Err(AppError::msg("The user did not allow this action. Nothing was changed."))
        }
    }

    /// Hand a tool call to the webview and wait for `ui_tool_result`.
    async fn ask_webview(&self, name: &str, args: Value) -> AppResult<Value> {
        let state = self.app.state::<AppState>();
        let call_id = uuid::Uuid::new_v4().to_string();
        let (tx, mut rx) = oneshot::channel();
        state.pending_ui.lock().map_err(|_| AppError::msg("internal lock error"))?.insert(call_id.clone(), tx);
        TauriEmitter(self.app.clone()).emit(names::AI_UI, json!({ "runId": self.run_id, "callId": call_id, "name": name, "args": args }));

        let deadline = Instant::now() + Duration::from_secs(900); // OCR and exports can be slow
        loop {
            match tokio::time::timeout(Duration::from_millis(400), &mut rx).await {
                Ok(Ok(reply)) => return reply.map_err(AppError::Msg),
                Ok(Err(_)) => return Err(AppError::msg("The viewer closed before answering.")),
                Err(_) => {
                    if self.cancel.load(Ordering::Relaxed) || Instant::now() > deadline {
                        if let Ok(mut m) = state.pending_ui.lock() {
                            m.remove(&call_id);
                        }
                        return Err(if self.cancel.load(Ordering::Relaxed) { AppError::Cancelled } else { AppError::msg("The viewer did not answer in time.") });
                    }
                }
            }
        }
    }
}

/// The webview reports the result of an `ai://ui` request.
#[tauri::command]
pub fn ui_tool_result(state: State<'_, AppState>, call_id: String, ok: bool, value: Option<Value>, error: Option<String>) -> bool {
    let tx = state.pending_ui.lock().ok().and_then(|mut m| m.remove(&call_id));
    match tx {
        Some(tx) => {
            let reply = if ok { Ok(value.unwrap_or(Value::Null)) } else { Err(error.unwrap_or_else(|| "The viewer could not do that.".into())) };
            tx.send(reply).is_ok()
        }
        None => false,
    }
}

// ------------------------------------------------------------------ retrieval

#[derive(Deserialize)]
pub struct PageText {
    pub page: u32,
    pub text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RagStatus {
    pub chunks: usize,
    pub semantic: bool,
    pub warning: Option<String>,
}

/// Index a document's text (extracted by pdf.js in the webview, so fonts and scripts are handled correctly).
#[tauri::command]
pub async fn rag_index(app: AppHandle<Rt>, state: State<'_, AppState>, doc_key: String, pages: Vec<PageText>) -> AppResult<RagStatus> {
    let pairs: Vec<(u32, String)> = pages.into_iter().map(|p| (p.page, p.text)).collect();
    index_pages(&app, &state, doc_key, pairs).await
}

/// Build (and, with an embedding model, embed) an index and keep it under `doc_key`. Page 0 means "no pages".
pub(crate) async fn index_pages(app: &AppHandle<Rt>, state: &AppState, doc_key: String, pairs: Vec<(u32, String)>) -> AppResult<RagStatus> {
    let mut index = tokio::task::spawn_blocking(move || DocIndex::build(&pairs)).await?;
    let chunks = index.chunks.len();
    let mut warning = None;

    let settings = state.settings();
    if let (Some(id), true) = (settings.active.embedding.clone(), chunks > 0) {
        let emitter = TauriEmitter(app.clone());
        match resolve::resolve_llm(&settings, &state.data_dir, &state.llama, &id, true).await {
            Ok(ep) => {
                let texts: Vec<String> = index.chunks.iter().map(|c| c.text.clone()).collect();
                let mut vectors: Vec<Vec<f32>> = Vec::with_capacity(texts.len());
                let mut failed = None;
                for batch in texts.chunks(16) {
                    match embed::embed(&ep.base_url, ep.api_key.as_deref(), &ep.model, batch).await {
                        Ok(mut v) if v.len() == batch.len() => vectors.append(&mut v),
                        Ok(_) => {
                            failed = Some("The embedding model returned an unexpected number of vectors.".to_string());
                            break;
                        }
                        Err(e) => {
                            failed = Some(e.to_string());
                            break;
                        }
                    }
                    emitter.emit(names::RAG_PROGRESS, json!({ "docKey": doc_key, "done": vectors.len(), "total": texts.len() }));
                }
                match failed {
                    None => index.vectors = Some(vectors),
                    Some(e) => warning = Some(format!("Semantic search is off for this document ({e}). Keyword search still works.")),
                }
            }
            Err(e) => warning = Some(format!("Semantic search is off ({e}). Keyword search still works.")),
        }
    }
    let semantic = index.vectors.is_some();
    index.model = if semantic { settings.active.embedding.clone() } else { None };
    // Keep a copy in the cache folder so the document is not read and embedded again next time (and after a restart).
    // A failure here only costs that speed-up, so it is not an error.
    let dir = state.index_cache_dir();
    let index = Arc::new(index);
    let saved = index.clone();
    let key = doc_key.clone();
    let _ = tokio::task::spawn_blocking(move || {
        if store::save(&dir, &key, &saved).is_ok() {
            store::prune_default(&dir);
        }
    })
    .await;
    state.indexes.lock().map_err(|_| AppError::msg("internal lock error"))?.insert(doc_key, index);
    Ok(RagStatus { chunks, semantic, warning })
}

/// Which of these keys already have an index (in memory or in the cache folder), so files that were read before
/// are not read again. Indexes found in the cache folder are loaded into memory here, ready for search.
#[tauri::command]
pub async fn rag_status(app: AppHandle<Rt>, keys: Vec<String>) -> AppResult<Vec<String>> {
    let handle = app.clone();
    Ok(tokio::task::spawn_blocking(move || {
        let state = handle.state::<AppState>();
        keys.into_iter().filter(|k| state.cached_index(k).is_some()).collect()
    })
    .await?)
}

/// Size of the saved search indexes.
#[tauri::command]
pub fn index_cache_stats(state: State<'_, AppState>) -> store::IndexCacheStats {
    store::stats(&state.index_cache_dir())
}

/// Delete every saved search index. Returns the bytes freed. Indexes already in memory keep working until the
/// app closes; they are saved again the next time a document is read.
#[tauri::command]
pub fn index_cache_clear(state: State<'_, AppState>) -> u64 {
    store::clear(&state.index_cache_dir())
}

/// Free the in-memory copy (the saved copy in the cache folder stays, so reopening the file is quick).
#[tauri::command]
pub fn rag_drop(state: State<'_, AppState>, doc_key: String) {
    if let Ok(mut m) = state.indexes.lock() {
        m.remove(&doc_key);
    }
}

#[tauri::command]
pub async fn rag_search(app: AppHandle<Rt>, state: State<'_, AppState>, doc_key: String, query: String, k: Option<usize>) -> AppResult<Vec<Hit>> {
    let index = state.indexes.lock().map_err(|_| AppError::msg("internal lock error"))?.get(&doc_key).cloned().ok_or_else(|| AppError::msg("This document has not been indexed yet."))?;
    let qv = if index.vectors.is_some() { query_vector(&app, &query).await } else { None };
    Ok(index.retrieve(&query, qv.as_deref(), k.unwrap_or(8).clamp(1, 30)))
}
