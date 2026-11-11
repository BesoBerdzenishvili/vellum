//! Local AI layer: model discovery, runtime management, streaming chat + agent loop, embeddings.
pub mod chat;
pub mod discovery;
pub mod embed;
pub mod resolve;
pub mod runtime;

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ModelKind {
    Llm,
    Tts,
    Embedding,
}

/// How a model is executed once selected.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Runtime {
    /// Already served over HTTP by Ollama, LM Studio or another server.
    Remote,
    /// A GGUF file we serve with a local `llama-server` process.
    LlamaServer,
    /// A Piper voice (.onnx + .onnx.json) run by the engine built into Vellum.
    Piper,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ModelEntry {
    /// Stable id: "<source id>::<name or relative path>".
    pub id: String,
    pub source_id: String,
    pub source_label: String,
    pub name: String,
    pub kind: ModelKind,
    pub runtime: Runtime,
    /// "gguf", "onnx", or "remote".
    pub format: String,
    /// Absolute path for file-backed models.
    pub path: Option<String>,
    pub size_bytes: Option<u64>,
    /// Hint that the model accepts images (name heuristic or server capability).
    pub vision: bool,
}

pub fn looks_like_embedding(name: &str) -> bool {
    let n = name.to_lowercase();
    ["embed", "bge-", "minilm", "e5-", "gte-", "arctic-embed", "nomic-bert"]
        .iter()
        .any(|k| n.contains(k))
}

pub fn looks_like_tts(name: &str) -> bool {
    let n = name.to_lowercase();
    ["tts", "kokoro", "piper", "xtts", "bark", "orpheus", "speech"]
        .iter()
        .any(|k| n.contains(k))
}

pub fn looks_like_vision(name: &str) -> bool {
    let n = name.to_lowercase();
    ["vl", "vision", "llava", "minicpm-v", "gemma3", "moondream", "pixtral", "qwen2.5vl", "bakllava"]
        .iter()
        .any(|k| n.contains(k))
}
