//! Finds models: remote servers (Ollama / LM Studio / OpenAI-compatible) and model files in folders.
use super::{looks_like_embedding, looks_like_tts, looks_like_vision, ModelEntry, ModelKind, Runtime};
use crate::error::{AppError, AppResult};
use crate::settings::{ModelSource, SourceSpec};
use serde_json::Value;
use std::path::Path;
use std::time::Duration;
use walkdir::WalkDir;

pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(3))
        .build()
        .expect("reqwest client")
}

/// Base URL of the OpenAI-compatible API (".../v1") for a remote source.
pub fn openai_base(spec: &SourceSpec) -> Option<(String, Option<String>)> {
    let trim = |u: &str| u.trim_end_matches('/').to_string();
    match spec {
        SourceSpec::Ollama { base_url } | SourceSpec::LmStudio { base_url } => {
            Some((format!("{}/v1", trim(base_url).trim_end_matches("/v1")), None))
        }
        SourceSpec::OpenAiCompatible { base_url, api_key } => {
            let b = trim(base_url);
            let b = if b.ends_with("/v1") { b } else { format!("{b}/v1") };
            Some((b, api_key.clone()))
        }
        _ => None,
    }
}

/// List models for one source. Unreachable servers return an error string the UI shows inline;
/// they must never fail the whole listing.
pub async fn list_source(source: &ModelSource) -> AppResult<Vec<ModelEntry>> {
    match &source.spec {
        SourceSpec::Ollama { base_url } => list_ollama(source, base_url).await,
        SourceSpec::LmStudio { base_url } => list_lmstudio(source, base_url).await,
        SourceSpec::OpenAiCompatible { .. } => list_openai(source).await,
        SourceSpec::LinkedFolder { path } | SourceSpec::Imported { path } => {
            let p = path.clone();
            let src = source.clone();
            Ok(tokio::task::spawn_blocking(move || scan_folder(&src, Path::new(&p))).await?)
        }
    }
}

fn entry_remote(source: &ModelSource, name: &str, kind: ModelKind, size: Option<u64>, vision: bool) -> ModelEntry {
    ModelEntry {
        id: format!("{}::{}", source.id, name),
        source_id: source.id.clone(),
        source_label: source.label.clone(),
        name: name.to_string(),
        kind,
        runtime: Runtime::Remote,
        format: "remote".into(),
        path: None,
        size_bytes: size,
        vision,
    }
}

async fn list_ollama(source: &ModelSource, base: &str) -> AppResult<Vec<ModelEntry>> {
    let url = format!("{}/api/tags", base.trim_end_matches('/'));
    let v: Value = client().get(url).send().await?.error_for_status()?.json().await?;
    let mut out = vec![];
    for m in v["models"].as_array().cloned().unwrap_or_default() {
        let name = m["name"].as_str().unwrap_or_default();
        if name.is_empty() {
            continue;
        }
        let kind = if looks_like_embedding(name) { ModelKind::Embedding } else { ModelKind::Llm };
        out.push(entry_remote(source, name, kind, m["size"].as_u64(), looks_like_vision(name)));
    }
    Ok(out)
}

async fn list_lmstudio(source: &ModelSource, base: &str) -> AppResult<Vec<ModelEntry>> {
    let base = base.trim_end_matches('/').trim_end_matches("/v1");
    // LM Studio's REST API reports the model type; fall back to the OpenAI listing.
    let rich = client().get(format!("{base}/api/v0/models")).send().await;
    if let Ok(resp) = rich {
        if resp.status().is_success() {
            if let Ok(v) = resp.json::<Value>().await {
                let mut out = vec![];
                for m in v["data"].as_array().cloned().unwrap_or_default() {
                    let name = m["id"].as_str().unwrap_or_default();
                    let kind = match m["type"].as_str() {
                        Some("embeddings") => ModelKind::Embedding,
                        _ => ModelKind::Llm,
                    };
                    let vision = m["type"].as_str() == Some("vlm") || looks_like_vision(name);
                    if !name.is_empty() {
                        out.push(entry_remote(source, name, kind, None, vision));
                    }
                }
                return Ok(out);
            }
        }
    }
    list_openai(source).await
}

async fn list_openai(source: &ModelSource) -> AppResult<Vec<ModelEntry>> {
    let (base, key) = openai_base(&source.spec).ok_or_else(|| AppError::msg("not a remote source"))?;
    let mut req = client().get(format!("{base}/models"));
    if let Some(k) = key {
        req = req.bearer_auth(k);
    }
    let v: Value = req.send().await?.error_for_status()?.json().await?;
    let mut out = vec![];
    for m in v["data"].as_array().cloned().unwrap_or_default() {
        let name = m["id"].as_str().unwrap_or_default();
        if name.is_empty() {
            continue;
        }
        let kind = if looks_like_tts(name) {
            ModelKind::Tts
        } else if looks_like_embedding(name) {
            ModelKind::Embedding
        } else {
            ModelKind::Llm
        };
        out.push(entry_remote(source, name, kind, None, looks_like_vision(name)));
    }
    Ok(out)
}

/// Scan a folder tree for model files:
///  - `*.gguf`  → LLM (or embedding by name); `mmproj*` companions are skipped
///  - `*.onnx` with a sibling `*.onnx.json` → Piper voice
pub fn scan_folder(source: &ModelSource, root: &Path) -> Vec<ModelEntry> {
    let mut out = vec![];
    for e in WalkDir::new(root).max_depth(6).into_iter().filter_map(|e| e.ok()) {
        if !e.file_type().is_file() {
            continue;
        }
        let path = e.path();
        let file = path.file_name().and_then(|s| s.to_str()).unwrap_or_default().to_string();
        let lower = file.to_lowercase();
        let rel = path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/");
        let size = e.metadata().ok().map(|m| m.len());

        let (kind, runtime, format) = if lower.ends_with(".gguf") {
            if lower.contains("mmproj") {
                continue;
            }
            // Split GGUF shards: only list the first shard.
            if let Some(idx) = lower.find("-of-") {
                if !lower[..idx].ends_with("00001") {
                    continue;
                }
            }
            let kind = if looks_like_embedding(&lower) { ModelKind::Embedding } else { ModelKind::Llm };
            (kind, Runtime::LlamaServer, "gguf")
        } else if lower.ends_with(".onnx") && path.with_file_name(format!("{file}.json")).exists() {
            (ModelKind::Tts, Runtime::Piper, "onnx")
        } else {
            continue;
        };

        let name = file.trim_end_matches(".gguf").trim_end_matches(".onnx").to_string();
        out.push(ModelEntry {
            id: format!("{}::{}", source.id, rel),
            source_id: source.id.clone(),
            source_label: source.label.clone(),
            vision: kind == ModelKind::Llm && (looks_like_vision(&lower) || has_mmproj(path)),
            name,
            kind,
            runtime,
            format: format.into(),
            path: Some(path.to_string_lossy().to_string()),
            size_bytes: size,
        });
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

fn has_mmproj(model: &Path) -> bool {
    model
        .parent()
        .and_then(|d| std::fs::read_dir(d).ok())
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .any(|e| e.file_name().to_string_lossy().to_lowercase().contains("mmproj"))
        })
        .unwrap_or(false)
}

/// Companion projector file for vision GGUFs, if present next to the model.
pub fn find_mmproj(model: &Path) -> Option<String> {
    let dir = model.parent()?;
    std::fs::read_dir(dir).ok()?.filter_map(|e| e.ok()).find_map(|e| {
        let n = e.file_name().to_string_lossy().to_string();
        let l = n.to_lowercase();
        (l.contains("mmproj") && l.ends_with(".gguf")).then(|| e.path().to_string_lossy().to_string())
    })
}
