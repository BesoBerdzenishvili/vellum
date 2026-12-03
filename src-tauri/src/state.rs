//! Shared application state, managed by Tauri and handed to commands.
use crate::ai::runtime::LlamaRuntime;
use crate::error::AppResult;
use crate::rag::{store, DocIndex};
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
    /// Tauri's cache directory (`app_cache_dir()`). Things here can be rebuilt, so they may be deleted at any time.
    pub cache_dir: PathBuf,
    pub settings: RwLock<Settings>,
    pub llama: LlamaRuntime,
    /// Retrieval indexes by document fingerprint. A copy of each is saved under `index_cache_dir()` (see `rag::store`).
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
    pub fn new(config_dir: PathBuf, data_dir: PathBuf, cache_dir: PathBuf) -> Self {
        let settings = Settings::load(&config_dir);
        AppState {
            config_dir,
            data_dir,
            cache_dir,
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

    /// Saved retrieval indexes: `<cache>/index`.
    pub fn index_cache_dir(&self) -> PathBuf {
        self.cache_dir.join("index")
    }

    /// The index for `key`: from memory, else from the saved copy (which is then kept in memory).
    /// A saved copy is ignored when it was embedded by a different model than the active one (see `store::load`).
    /// Reads the disk, so call it from `spawn_blocking` in async code.
    pub fn cached_index(&self, key: &str) -> Option<Arc<DocIndex>> {
        let dir = self.index_cache_dir();
        if let Some(ix) = self.indexes.lock().ok()?.get(key).cloned() {
            store::touch(&dir, key);
            return Some(ix);
        }
        let model = self.settings().active.embedding;
        let ix = Arc::new(store::load(&dir, key, model.as_deref())?);
        self.indexes.lock().ok()?.insert(key.to_string(), ix.clone());
        Some(ix)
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
