//! Text-to-speech with a per-document audio cache.
//!
//! Flow: the webview asks `tts_split` to cut text into chunks (so keys match everywhere), then either
//! plays chunks on demand with `tts_chunk` (generate once, cached forever) or pre-renders a whole
//! document with `tts_prerender`. Speed is applied by the player, so one cache serves every speed.
use super::{Rt, TauriEmitter};
use crate::ai::resolve::resolve_tts;
use crate::error::{AppError, AppResult};
use crate::events::{names, Emitter};
use crate::state::AppState;
use crate::tts::cache::{self, CacheStats};
use crate::tts::engine::Engine;
use crate::tts::{split_for_speech, Voice};
use serde::Serialize;
use serde_json::json;
use std::sync::atomic::Ordering;
use tauri::ipc::Response;
use tauri::{AppHandle, State};

fn active_engine(state: &AppState) -> AppResult<(Engine, Option<String>)> {
    let s = state.settings();
    let id = s.active.tts.clone().ok_or_else(|| AppError::Unavailable("Choose a voice model first (Models menu).".into()))?;
    Ok((resolve_tts(&s, &id)?, s.active.voice))
}

fn voice_or_default(engine: &Engine, voice: Option<String>, saved: Option<String>) -> String {
    voice.or(saved).unwrap_or_else(|| match engine {
        Engine::Piper { .. } => "0".into(),
        Engine::Http { .. } => "alloy".into(),
    })
}

#[tauri::command]
pub async fn tts_voices(state: State<'_, AppState>) -> AppResult<Vec<Voice>> {
    let (engine, _) = active_engine(&state)?;
    Ok(engine.voices().await)
}

#[tauri::command]
pub fn tts_split(text: String) -> Vec<String> {
    split_for_speech(&text, 300)
}

/// WAV bytes for one chunk. Served from the cache when present, generated and cached otherwise.
#[tauri::command]
pub async fn tts_chunk(state: State<'_, AppState>, doc_key: String, text: String, voice: Option<String>) -> AppResult<Response> {
    let (engine, saved) = active_engine(&state)?;
    let voice = voice_or_default(&engine, voice, saved);
    let key = cache::chunk_key(&engine.id(), &voice, &text);
    let root = state.tts_cache_dir();
    if let Some(p) = cache::get(&root, &doc_key, &key) {
        return Ok(Response::new(tokio::fs::read(p).await?));
    }
    let wav = engine.synthesize(&text, &voice).await?;
    cache::put(&root, &doc_key, &key, &wav)?;
    Ok(Response::new(wav))
}

#[derive(Serialize)]
pub struct Coverage {
    pub cached: usize,
    pub total: usize,
}

#[tauri::command]
pub fn tts_coverage(state: State<'_, AppState>, doc_key: String, chunks: Vec<String>, voice: Option<String>) -> AppResult<Coverage> {
    let (engine, saved) = active_engine(&state)?;
    let voice = voice_or_default(&engine, voice, saved);
    let id = engine.id();
    let root = state.tts_cache_dir();
    let cached = chunks.iter().filter(|c| cache::get(&root, &doc_key, &cache::chunk_key(&id, &voice, c)).is_some()).count();
    Ok(Coverage { cached, total: chunks.len() })
}

/// Generate audio for all chunks in the background. Emits `tts://progress` {runId, done, total, finished, error?}.
#[tauri::command]
pub async fn tts_prerender(app: AppHandle<Rt>, state: State<'_, AppState>, run_id: String, doc_key: String, chunks: Vec<String>, voice: Option<String>) -> AppResult<()> {
    let (engine, saved) = active_engine(&state)?;
    let voice = voice_or_default(&engine, voice, saved);
    let cancel = state.register_run(&run_id);
    let root = state.tts_cache_dir();
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let emitter = TauriEmitter(handle.clone());
        let id = engine.id();
        let total = chunks.len();
        let mut error = None;
        let mut done = 0;
        for chunk in &chunks {
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            let key = cache::chunk_key(&id, &voice, chunk);
            if cache::get(&root, &doc_key, &key).is_none() {
                match engine.synthesize(chunk, &voice).await.and_then(|wav| cache::put(&root, &doc_key, &key, &wav)) {
                    Ok(_) => {}
                    Err(e) => {
                        error = Some(e.to_string());
                        break;
                    }
                }
            }
            done += 1;
            emitter.emit(names::TTS_PROGRESS, json!({ "runId": run_id, "done": done, "total": total, "finished": false }));
        }
        emitter.emit(
            names::TTS_PROGRESS,
            json!({ "runId": run_id, "done": done, "total": total, "finished": error.is_none() && done == total, "cancelled": cancel.load(Ordering::Relaxed), "error": error }),
        );
        tauri::Manager::state::<AppState>(&handle).finish_run(&run_id);
    });
    Ok(())
}

#[tauri::command]
pub fn tts_cancel(state: State<'_, AppState>, run_id: String) {
    state.cancel_run(&run_id);
}

#[tauri::command]
pub fn tts_cache_stats(state: State<'_, AppState>) -> CacheStats {
    cache::stats(&state.tts_cache_dir())
}

/// Delete one document's audio, or all of it when `doc_key` is omitted. Returns bytes freed.
#[tauri::command]
pub fn tts_cache_clear(state: State<'_, AppState>, doc_key: Option<String>) -> AppResult<u64> {
    cache::clear(&state.tts_cache_dir(), doc_key.as_deref())
}
