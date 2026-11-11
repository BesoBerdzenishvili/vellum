//! Embeddings through any OpenAI-compatible server (`POST /v1/embeddings`).
use crate::error::{AppError, AppResult};
use serde_json::{json, Value};
use std::time::Duration;

pub async fn embed(base_url: &str, api_key: Option<&str>, model: &str, inputs: &[String]) -> AppResult<Vec<Vec<f32>>> {
    let client = reqwest::Client::builder().timeout(Duration::from_secs(120)).build()?;
    let mut req = client
        .post(format!("{}/embeddings", base_url.trim_end_matches('/')))
        .json(&json!({ "model": model, "input": inputs }));
    if let Some(k) = api_key {
        req = req.bearer_auth(k);
    }
    let v: Value = req.send().await?.error_for_status()?.json().await?;
    let data = v["data"].as_array().ok_or_else(|| AppError::msg("embedding response had no data"))?;
    let mut out = Vec::with_capacity(data.len());
    for d in data {
        let vec: Vec<f32> = d["embedding"]
            .as_array()
            .ok_or_else(|| AppError::msg("embedding missing"))?
            .iter()
            .filter_map(|x| x.as_f64().map(|f| f as f32))
            .collect();
        out.push(vec);
    }
    Ok(out)
}
