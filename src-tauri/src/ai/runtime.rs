//! Serves GGUF files from linked/imported folders by supervising a local `llama-server` (llama.cpp).
//! Ollama and LM Studio models do not go through here: they are already served.
use crate::error::{AppError, AppResult};
use std::collections::HashMap;
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

struct Running {
    base_url: String,
    embedding: bool,
    #[allow(dead_code)]
    child: Child, // kill_on_drop(true): the process dies with us
}

#[derive(Default)]
pub struct LlamaRuntime {
    running: Mutex<HashMap<String, Running>>,
}

/// Locate `llama-server`: explicit setting, then next to the app data dir, then PATH.
pub fn find_llama_server(configured: Option<&str>, data_dir: &Path) -> Option<String> {
    if let Some(p) = configured.filter(|p| !p.is_empty()) {
        if Path::new(p).exists() {
            return Some(p.to_string());
        }
    }
    let exe = if cfg!(windows) { "llama-server.exe" } else { "llama-server" };
    let local = data_dir.join("runtime").join(exe);
    if local.exists() {
        return Some(local.to_string_lossy().to_string());
    }
    crate::tools::external::which(exe)
}

impl LlamaRuntime {
    /// Start (or reuse) a server for `model_path` and return its OpenAI base URL ("http://127.0.0.1:PORT/v1").
    pub async fn ensure(
        &self,
        binary: &str,
        model_path: &str,
        ctx_size: u32,
        mmproj: Option<String>,
        embedding: bool,
    ) -> AppResult<String> {
        let mut map = self.running.lock().await;
        if let Some(r) = map.get(model_path) {
            if healthy(&r.base_url).await {
                return Ok(r.base_url.clone());
            }
        }
        map.remove(model_path);
        // Only one chat model at a time (RAM); embedding servers may coexist with it.
        if !embedding {
            map.retain(|_, r| r.embedding);
        }

        let port = free_port()?;
        let mut cmd = Command::new(binary);
        cmd.arg("-m").arg(model_path)
            .args(["--host", "127.0.0.1", "--port", &port.to_string()])
            .args(["-c", &ctx_size.to_string()]);
        if embedding {
            cmd.arg("--embeddings");
        } else {
            cmd.arg("--jinja"); // chat template with tool-call support
            if let Some(m) = mmproj {
                cmd.args(["--mmproj", &m]);
            }
        }
        cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        let child = cmd
            .spawn()
            .map_err(|e| AppError::msg(format!("Could not start llama-server ({binary}): {e}")))?;

        let base = format!("http://127.0.0.1:{port}");
        let deadline = Instant::now() + Duration::from_secs(180);
        loop {
            if healthy(&base).await {
                break;
            }
            if Instant::now() > deadline {
                return Err(AppError::msg("llama-server did not become ready within 3 minutes"));
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        let base_url = format!("{base}/v1");
        map.insert(model_path.to_string(), Running { base_url: base_url.clone(), embedding, child });
        Ok(base_url)
    }

    pub async fn stop_all(&self) {
        self.running.lock().await.clear();
    }
}

async fn healthy(base_url: &str) -> bool {
    let root = base_url.trim_end_matches("/v1");
    match reqwest::Client::builder().timeout(Duration::from_secs(2)).build() {
        Ok(c) => c.get(format!("{root}/health")).send().await.map(|r| r.status().is_success()).unwrap_or(false),
        Err(_) => false,
    }
}

fn free_port() -> AppResult<u16> {
    let l = std::net::TcpListener::bind("127.0.0.1:0")?;
    Ok(l.local_addr()?.port())
}
