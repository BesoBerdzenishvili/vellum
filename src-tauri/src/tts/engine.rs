//! Speech synthesis back-ends. Both return a complete WAV for one chunk of text.
use super::{piper_native, Voice};
use crate::error::{AppError, AppResult};
use serde_json::json;
use std::path::Path;
use std::time::Duration;

pub enum Engine {
    /// A Piper voice file, run by the engine built into Vellum (no external program).
    Piper { model_path: String },
    /// OpenAI-compatible `/v1/audio/speech` (Kokoro-FastAPI, openedai-speech, LM Studio plugins, ...).
    Http { base_url: String, api_key: Option<String>, model: String },
}

impl Engine {
    /// Identity used in cache keys. Changing model or engine never serves stale audio.
    pub fn id(&self) -> String {
        match self {
            Engine::Piper { model_path, .. } => format!("piper:{model_path}"),
            Engine::Http { base_url, model, .. } => format!("http:{base_url}:{model}"),
        }
    }

    pub async fn voices(&self) -> Vec<Voice> {
        match self {
            // A Piper model file is one voice; multi-speaker models list their speakers.
            Engine::Piper { model_path } => match piper_native::read_info(Path::new(model_path)) {
                Ok(info) => info.voices,
                Err(_) => {
                    let label = Path::new(model_path).file_stem().and_then(|s| s.to_str()).unwrap_or("voice").to_string();
                    vec![Voice { id: "0".into(), label }]
                }
            },
            Engine::Http { base_url, api_key, .. } => {
                // Kokoro-FastAPI exposes /audio/voices; others do not. Fall back to the OpenAI set.
                let url = format!("{}/audio/voices", base_url.trim_end_matches('/'));
                let mut req = crate::ai::discovery::client().get(url);
                if let Some(k) = api_key {
                    req = req.bearer_auth(k);
                }
                if let Ok(resp) = req.send().await {
                    if let Ok(v) = resp.json::<serde_json::Value>().await {
                        if let Some(arr) = v["voices"].as_array() {
                            let list: Vec<Voice> = arr
                                .iter()
                                .filter_map(|x| x.as_str())
                                .map(|s| Voice { id: s.into(), label: s.into() })
                                .collect();
                            if !list.is_empty() {
                                return list;
                            }
                        }
                    }
                }
                ["alloy", "echo", "fable", "onyx", "nova", "shimmer"]
                    .iter()
                    .map(|s| Voice { id: s.to_string(), label: s.to_string() })
                    .collect()
            }
        }
    }

    pub async fn synthesize(&self, text: &str, voice: &str) -> AppResult<Vec<u8>> {
        match self {
            Engine::Piper { model_path } => piper_native::synthesize(model_path, voice, text).await,
            Engine::Http { base_url, api_key, model } => http(base_url, api_key.as_deref(), model, voice, text).await,
        }
    }
}

async fn http(base: &str, key: Option<&str>, model: &str, voice: &str, text: &str) -> AppResult<Vec<u8>> {
    let client = reqwest::Client::builder().timeout(Duration::from_secs(180)).build()?;
    let mut req = client
        .post(format!("{}/audio/speech", base.trim_end_matches('/')))
        .json(&json!({ "model": model, "input": text, "voice": voice, "response_format": "wav" }));
    if let Some(k) = key {
        req = req.bearer_auth(k);
    }
    let resp = req.send().await?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::msg(format!("TTS server returned {status}: {}", body.chars().take(200).collect::<String>())));
    }
    Ok(resp.bytes().await?.to_vec())
}
