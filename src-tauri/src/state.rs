//! Shared application state, managed by Tauri and handed to commands.
use crate::ai::runtime::LlamaRuntime;
use crate::error::AppResult;
use crate::rag::DocIndex;
use crate::settings::Settings;
use crate::tools::ocr::OcrJob;
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, RwLock};
use tokio::sync::oneshot;

pub type UiReply = Result<Value, String>;

pub struct AppState {
    pub config_dir: PathBuf,
    pub data_dir: PathBuf,
    pub settings: RwLock<Settings>,
    pub llama: LlamaRuntime,
    /// Retrieval indexes by document fingerprint.
    pub indexes: Mutex<HashMap<String, Arc<DocIndex>>>,
    /// Agent → webview tool calls waiting for a reply, by call id.
    pub pending_ui: Mutex<HashMap<String, oneshot::Sender<UiReply>>>,
    /// Cancel flags for running chats and audio renders, by run id.
    pub runs: Mutex<HashMap<String, Arc<AtomicBool>>>,
    pub ocr_jobs: tokio::sync::Mutex<HashMap<String, OcrJob>>,
    /// PDFs the app was launched with (file association, "Open with"), until the UI takes them.
    pub launch_files: Mutex<Vec<String>>,
}

impl AppState {
    pub fn new(config_dir: PathBuf, data_dir: PathBuf) -> Self {
        let settings = Settings::load(&config_dir);
        AppState {
            config_dir,
            data_dir,
            settings: RwLock::new(settings),
            llama: LlamaRuntime::default(),
            indexes: Mutex::new(HashMap::new()),
            pending_ui: Mutex::new(HashMap::new()),
            runs: Mutex::new(HashMap::new()),
            ocr_jobs: tokio::sync::Mutex::new(HashMap::new()),
            launch_files: Mutex::new(Vec::new()),
        }
    }

    pub fn settings(&self) -> Settings {
        self.settings.read().expect("settings lock").clone()
    }

    /// Mutate settings and persist them atomically. Returns the new value.
    pub fn update_settings(&self, f: impl FnOnce(&mut Settings)) -> AppResult<Settings> {
        let mut g = self.settings.write().expect("settings lock");
        f(&mut g);
        g.save(&self.config_dir)?;
        Ok(g.clone())
    }

    pub fn tts_cache_dir(&self) -> PathBuf {
        self.data_dir.join("tts-cache")
    }

    pub fn models_dir(&self) -> PathBuf {
        self.data_dir.join("models")
    }

    pub fn register_run(&self, id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        self.runs.lock().expect("runs lock").insert(id.to_string(), flag.clone());
        flag
    }

    pub fn finish_run(&self, id: &str) {
        self.runs.lock().expect("runs lock").remove(id);
    }

    pub fn cancel_run(&self, id: &str) {
        if let Some(f) = self.runs.lock().expect("runs lock").get(id) {
            f.store(true, std::sync::atomic::Ordering::Relaxed);
        }
    }
}
