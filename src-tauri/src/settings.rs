//! Persisted user settings: where models come from and which ones are active.
use crate::error::AppResult;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SourceSpec {
    /// A running Ollama server. Default http://127.0.0.1:11434
    #[serde(rename_all = "camelCase")]
    Ollama { base_url: String },
    /// A running LM Studio local server. Default http://127.0.0.1:1234
    #[serde(rename_all = "camelCase")]
    LmStudio { base_url: String },
    /// Any OpenAI-compatible server (llama.cpp server, Kokoro-FastAPI, vLLM, ...).
    #[serde(rename_all = "camelCase")]
    OpenAiCompatible { base_url: String, api_key: Option<String> },
    /// A folder the user owns. Models are used in place and never copied.
    #[serde(rename_all = "camelCase")]
    LinkedFolder { path: String },
    /// A folder inside Vellum's data directory. Files were copied in by the user's request.
    #[serde(rename_all = "camelCase")]
    Imported { path: String },
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ModelSource {
    pub id: String,
    pub label: String,
    pub spec: SourceSpec,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ActiveModels {
    pub llm: Option<String>,
    pub tts: Option<String>,
    pub embedding: Option<String>,
    /// Voice id inside the active TTS model (OpenAI-style voice name for HTTP engines).
    pub voice: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct RuntimePaths {
    /// llama.cpp `llama-server` binary, used to serve GGUF files from linked/imported folders.
    pub llama_server: Option<String>,
    pub qpdf: Option<String>,
    pub ghostscript: Option<String>,
    pub tesseract: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub sources: Vec<ModelSource>,
    pub active: ActiveModels,
    pub runtime: RuntimePaths,
    pub llama_context_size: u32,
    /// Saved chats not used for this many days are deleted at start-up. 0 keeps them forever.
    #[serde(default)]
    pub chat_retention_days: u32,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            sources: vec![
                ModelSource {
                    id: "ollama".into(),
                    label: "Ollama".into(),
                    spec: SourceSpec::Ollama { base_url: "http://127.0.0.1:11434".into() },
                },
                ModelSource {
                    id: "lmstudio".into(),
                    label: "LM Studio".into(),
                    spec: SourceSpec::LmStudio { base_url: "http://127.0.0.1:1234".into() },
                },
            ],
            active: ActiveModels::default(),
            runtime: RuntimePaths::default(),
            llama_context_size: 8192,
            chat_retention_days: 0,
        }
    }
}

impl Settings {
    pub fn path(config_dir: &Path) -> PathBuf {
        config_dir.join("settings.json")
    }

    pub fn load(config_dir: &Path) -> Settings {
        std::fs::read_to_string(Self::path(config_dir))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, config_dir: &Path) -> AppResult<()> {
        std::fs::create_dir_all(config_dir)?;
        let tmp = config_dir.join("settings.json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(self)?)?;
        std::fs::rename(tmp, Self::path(config_dir))?;
        Ok(())
    }

    pub fn source(&self, id: &str) -> Option<&ModelSource> {
        self.sources.iter().find(|s| s.id == id)
    }
}
