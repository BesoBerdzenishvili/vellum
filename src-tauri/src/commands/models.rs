//! Model sources and selection: Ollama / LM Studio / any OpenAI-compatible server, linked folders, imported copies.
use super::{Rt, TauriEmitter};
use crate::ai::discovery;
use crate::ai::runtime::find_llama_server;
use crate::ai::ModelEntry;
use crate::error::{AppError, AppResult};
use crate::events::{names, Emitter};
use crate::settings::{ActiveModels, ModelSource, RuntimePaths, Settings, SourceSpec};
use crate::state::AppState;
use crate::tools::external::{self, Tool};
use serde::Serialize;
use serde_json::json;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceError {
    pub source_id: String,
    pub message: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsListing {
    pub models: Vec<ModelEntry>,
    /// Sources that could not be read (server not running, folder missing). Shown inline; never fatal.
    pub errors: Vec<SourceError>,
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Settings {
    state.settings()
}

#[tauri::command]
pub async fn list_models(state: State<'_, AppState>) -> AppResult<ModelsListing> {
    let sources = state.settings().sources;
    let results = futures_util::future::join_all(sources.iter().map(|s| async move { (s.id.clone(), discovery::list_source(s).await) })).await;
    let mut listing = ModelsListing { models: vec![], errors: vec![] };
    for (id, r) in results {
        match r {
            Ok(mut m) => listing.models.append(&mut m),
            Err(e) => listing.errors.push(SourceError { source_id: id, message: friendly(&e) }),
        }
    }
    Ok(listing)
}

fn friendly(e: &AppError) -> String {
    match e {
        AppError::Net(n) if n.is_connect() || n.is_timeout() => "Not running or not reachable.".into(),
        other => other.to_string(),
    }
}

fn slug(s: &str) -> String {
    let t: String = s.chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' }).collect();
    t.trim_matches('-').to_string()
}

fn unique_id(settings: &Settings, base: &str) -> String {
    let base = if base.is_empty() { "source".to_string() } else { slug(base) };
    let mut id = base.clone();
    let mut n = 2;
    while settings.source(&id).is_some() {
        id = format!("{base}-{n}");
        n += 1;
    }
    id
}

/// Add an Ollama, LM Studio or other OpenAI-compatible server.
#[tauri::command]
pub fn add_server(state: State<'_, AppState>, kind: String, label: String, base_url: String, api_key: Option<String>) -> AppResult<ModelSource> {
    let spec = match kind.as_str() {
        "ollama" => SourceSpec::Ollama { base_url },
        "lmstudio" => SourceSpec::LmStudio { base_url },
        "openai" => SourceSpec::OpenAiCompatible { base_url, api_key },
        _ => return Err("kind must be ollama, lmstudio or openai".into()),
    };
    let mut created = None;
    state.update_settings(|s| {
        let id = unique_id(s, &label);
        let src = ModelSource { id, label: label.clone(), spec };
        created = Some(src.clone());
        s.sources.push(src);
    })?;
    Ok(created.expect("source created"))
}

/// Link a folder: models are used where they are and never copied. The folder may hold many models.
#[tauri::command]
pub fn link_folder(state: State<'_, AppState>, path: String, label: Option<String>) -> AppResult<ModelSource> {
    let p = Path::new(&path);
    if !p.is_dir() {
        return Err(AppError::msg(format!("{path} is not a folder.")));
    }
    let name = label.unwrap_or_else(|| p.file_name().and_then(|n| n.to_str()).unwrap_or("Folder").to_string());
    let mut created = None;
    state.update_settings(|s| {
        if let Some(existing) = s.sources.iter().find(|x| matches!(&x.spec, SourceSpec::LinkedFolder { path: q } if q == &path)) {
            created = Some(existing.clone());
            return;
        }
        let src = ModelSource { id: unique_id(s, &name), label: name.clone(), spec: SourceSpec::LinkedFolder { path: path.clone() } };
        created = Some(src.clone());
        s.sources.push(src);
    })?;
    Ok(created.expect("source created"))
}

#[tauri::command]
pub fn update_server(state: State<'_, AppState>, id: String, base_url: String, api_key: Option<String>) -> AppResult<Settings> {
    state.update_settings(|s| {
        if let Some(src) = s.sources.iter_mut().find(|x| x.id == id) {
            src.spec = match &src.spec {
                SourceSpec::Ollama { .. } => SourceSpec::Ollama { base_url },
                SourceSpec::LmStudio { .. } => SourceSpec::LmStudio { base_url },
                SourceSpec::OpenAiCompatible { .. } => SourceSpec::OpenAiCompatible { base_url, api_key },
                other => other.clone(),
            };
        }
    })
}

/// Remove a source from the menu. Files in linked or imported folders are never deleted here.
#[tauri::command]
pub fn remove_source(state: State<'_, AppState>, id: String) -> AppResult<Settings> {
    state.update_settings(|s| {
        s.sources.retain(|x| x.id != id);
        let prefix = format!("{id}::");
        for slot in [&mut s.active.llm, &mut s.active.tts, &mut s.active.embedding] {
            if slot.as_deref().map(|v| v.starts_with(&prefix)).unwrap_or(false) {
                *slot = None;
            }
        }
    })
}

/// Copy a model file into Vellum's own folder so it keeps working if the original moves.
/// Companion files (Piper `.onnx.json`, vision `mmproj`) come along.
#[tauri::command]
pub async fn import_model(app: AppHandle<Rt>, state: State<'_, AppState>, path: String) -> AppResult<ModelSource> {
    let src = PathBuf::from(&path);
    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if !src.is_file() || !matches!(ext.as_str(), "gguf" | "onnx") {
        return Err("Choose a .gguf model or a Piper .onnx voice file.".into());
    }
    let mut files = vec![src.clone()];
    if ext == "onnx" {
        let json = src.with_file_name(format!("{}.json", src.file_name().and_then(|n| n.to_str()).unwrap_or("")));
        if !json.is_file() {
            return Err("A Piper voice needs its .onnx.json file next to it.".into());
        }
        files.push(json);
    } else if let Some(mm) = discovery::find_mmproj(&src) {
        files.push(PathBuf::from(mm));
    }
    let dest_dir = state.models_dir();
    tokio::fs::create_dir_all(&dest_dir).await?;
    for f in &files {
        let target = dest_dir.join(f.file_name().expect("file name"));
        if target.exists() {
            return Err(AppError::msg(format!("{} is already imported.", target.file_name().unwrap().to_string_lossy())));
        }
    }
    let mut total = 0u64;
    for f in &files {
        total += tokio::fs::metadata(f).await?.len();
    }
    let emitter = TauriEmitter(app.clone());
    let mut copied = 0u64;
    let mut last_pct = 101u64;
    for f in &files {
        let target = dest_dir.join(f.file_name().expect("file name"));
        let tmp = dest_dir.join(format!("{}.part", f.file_name().unwrap().to_string_lossy()));
        let mut input = tokio::fs::File::open(f).await?;
        let mut output = tokio::fs::File::create(&tmp).await?;
        let mut buf = vec![0u8; 4 * 1024 * 1024];
        loop {
            let n = input.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            output.write_all(&buf[..n]).await?;
            copied += n as u64;
            let pct = copied * 100 / total.max(1);
            if pct != last_pct {
                last_pct = pct;
                emitter.emit(names::MODEL_PROGRESS, json!({ "file": f.file_name().unwrap().to_string_lossy(), "copied": copied, "total": total, "percent": pct }));
            }
        }
        output.flush().await?;
        drop(output);
        tokio::fs::rename(&tmp, &target).await?;
    }
    let dir_str = dest_dir.to_string_lossy().to_string();
    let mut result = None;
    state.update_settings(|s| {
        if let Some(existing) = s.sources.iter().find(|x| x.id == "imported") {
            result = Some(existing.clone());
        } else {
            let src = ModelSource { id: "imported".into(), label: "Imported models".into(), spec: SourceSpec::Imported { path: dir_str.clone() } };
            result = Some(src.clone());
            s.sources.push(src);
        }
    })?;
    Ok(result.expect("imported source"))
}

#[tauri::command]
pub fn set_active_models(state: State<'_, AppState>, active: ActiveModels) -> AppResult<Settings> {
    state.update_settings(|s| s.active = active)
}

#[tauri::command]
pub fn set_runtime_paths(state: State<'_, AppState>, runtime: RuntimePaths, llama_context_size: Option<u32>) -> AppResult<Settings> {
    state.update_settings(|s| {
        s.runtime = runtime;
        if let Some(c) = llama_context_size {
            s.llama_context_size = c.clamp(1024, 262_144);
        }
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    pub qpdf: Option<String>,
    pub ghostscript: Option<String>,
    pub tesseract: Option<String>,
    pub llama_server: Option<String>,
}

/// Which optional engines were found, so the UI can enable or explain features.
#[tauri::command]
pub fn runtime_status(state: State<'_, AppState>) -> RuntimeStatus {
    let s = state.settings();
    let r = &s.runtime;
    RuntimeStatus {
        qpdf: external::find(Tool::Qpdf, r.qpdf.as_deref()),
        ghostscript: external::find(Tool::Ghostscript, r.ghostscript.as_deref()),
        tesseract: external::find(Tool::Tesseract, r.tesseract.as_deref()),
        llama_server: find_llama_server(r.llama_server.as_deref(), &state.data_dir),
    }
}
