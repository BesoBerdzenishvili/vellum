use serde_json::Value;

/// Sink for streaming events (tokens, tool progress, job progress).
/// The Tauri layer implements this with `AppHandle::emit`; tests use a no-op.
pub trait Emitter: Send + Sync {
    fn emit(&self, event: &str, payload: Value);
}

pub struct NullEmitter;
impl Emitter for NullEmitter {
    fn emit(&self, _event: &str, _payload: Value) {}
}

/// Event names. Keep in sync with src/lib/events.ts.
pub mod names {
    pub const AI_DELTA: &str = "ai://delta";
    pub const AI_TOOL: &str = "ai://tool";
    pub const AI_UI: &str = "ai://ui";
    pub const AI_DONE: &str = "ai://done";
    pub const TTS_PROGRESS: &str = "tts://progress";
    pub const MODEL_PROGRESS: &str = "models://progress";
    pub const RAG_PROGRESS: &str = "rag://progress";
    /// PDFs opened from the OS while the app was already running (payload: array of paths).
    pub const OPEN_FILES: &str = "app://open-files";
}
