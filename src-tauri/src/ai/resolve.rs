//! Turns a model id from the menu into something we can call.
use super::discovery::{self, openai_base};
use super::runtime::{find_llama_server, LlamaRuntime};
use crate::error::{AppError, AppResult};
use crate::settings::{Settings, SourceSpec};
use crate::tts::engine::Engine;
use std::path::{Component, Path, PathBuf};

#[derive(Clone, Debug)]
pub struct Endpoint {
    /// OpenAI-compatible base, ending in /v1.
    pub base_url: String,
    pub api_key: Option<String>,
    pub model: String,
}

/// "<source id>::<name or relative path>"
pub fn split_id(id: &str) -> AppResult<(&str, &str)> {
    id.split_once("::").ok_or_else(|| AppError::msg(format!("Unknown model id: {id}")))
}

/// Join a user-supplied relative path onto a folder root without allowing escape.
pub fn safe_join(root: &Path, rel: &str) -> AppResult<PathBuf> {
    let rel_path = Path::new(rel);
    if rel_path.is_absolute() || rel_path.components().any(|c| matches!(c, Component::ParentDir | Component::Prefix(_) | Component::RootDir)) {
        return Err(AppError::msg("Model path must stay inside its folder."));
    }
    Ok(root.join(rel_path))
}

fn folder_of(spec: &SourceSpec) -> Option<&str> {
    match spec {
        SourceSpec::LinkedFolder { path } | SourceSpec::Imported { path } => Some(path),
        _ => None,
    }
}

pub async fn resolve_llm(settings: &Settings, data_dir: &Path, llama: &LlamaRuntime, model_id: &str, embedding: bool) -> AppResult<Endpoint> {
    let (source_id, rest) = split_id(model_id)?;
    let source = settings.source(source_id).ok_or_else(|| AppError::msg(format!("Model source \"{source_id}\" no longer exists.")))?;
    if let Some((base_url, api_key)) = openai_base(&source.spec) {
        return Ok(Endpoint { base_url, api_key, model: rest.to_string() });
    }
    let root = folder_of(&source.spec).ok_or_else(|| AppError::msg("Unsupported model source."))?;
    let path = safe_join(Path::new(root), rest)?;
    if !path.is_file() {
        return Err(AppError::msg(format!("Model file is missing: {}", path.display())));
    }
    let bin = find_llama_server(settings.runtime.llama_server.as_deref(), data_dir).ok_or_else(|| {
        AppError::Unavailable(
            "llama-server (from llama.cpp) is needed to run models from a folder. Download it from github.com/ggml-org/llama.cpp/releases and set its path in Settings → Runtimes, or use Ollama / LM Studio instead.".into(),
        )
    })?;
    let mmproj = if embedding { None } else { discovery::find_mmproj(&path) };
    let base = llama.ensure(&bin, &path.to_string_lossy(), settings.llama_context_size, mmproj, embedding).await?;
    Ok(Endpoint { base_url: base, api_key: None, model: "local".into() })
}

pub fn resolve_tts(settings: &Settings, model_id: &str) -> AppResult<Engine> {
    let (source_id, rest) = split_id(model_id)?;
    let source = settings.source(source_id).ok_or_else(|| AppError::msg(format!("Voice source \"{source_id}\" no longer exists.")))?;
    if let Some((base_url, api_key)) = openai_base(&source.spec) {
        return Ok(Engine::Http { base_url, api_key, model: rest.to_string() });
    }
    let root = folder_of(&source.spec).ok_or_else(|| AppError::msg("Unsupported voice source."))?;
    let path = safe_join(Path::new(root), rest)?;
    if !path.is_file() {
        return Err(AppError::msg(format!("Voice file is missing: {}", path.display())));
    }
    if !crate::tts::piper_native::config_path(&path).is_file() {
        return Err(AppError::msg(format!(
            "A Piper voice needs its settings file next to it: {} is missing.",
            crate::tts::piper_native::config_path(&path).display()
        )));
    }
    Ok(Engine::Piper { model_path: path.to_string_lossy().to_string() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_join_blocks_escape() {
        let root = Path::new("/models");
        assert!(safe_join(root, "a/b.gguf").is_ok());
        assert!(safe_join(root, "../etc/passwd").is_err());
        assert!(safe_join(root, "a/../../x").is_err());
        assert!(safe_join(root, "/abs").is_err());
    }

    #[test]
    fn splits_ids() {
        assert_eq!(split_id("ollama::llama3:8b").unwrap(), ("ollama", "llama3:8b"));
        assert!(split_id("nope").is_err());
    }

    #[test]
    fn remote_tts_becomes_http_engine() {
        let s = Settings::default();
        match resolve_tts(&s, "lmstudio::kokoro").unwrap() {
            Engine::Http { base_url, model, .. } => {
                assert_eq!(base_url, "http://127.0.0.1:1234/v1");
                assert_eq!(model, "kokoro");
            }
            _ => panic!("expected http engine"),
        }
    }
}
