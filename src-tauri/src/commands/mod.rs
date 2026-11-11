//! Tauri commands: the only surface the webview can call. Keep them thin: parse arguments, call
//! the pure modules, return serialisable results. No business logic here.
pub mod ai;
pub mod chats;
pub mod context;
pub mod models;
pub mod pdf;
pub mod tts;

use crate::events::Emitter;
use serde_json::Value;
use tauri::Emitter as _;

/// The runtime the commands are written against: the real webview in the app, a mock in `check-commands`.
#[cfg(feature = "desktop")]
pub type Rt = tauri::Wry;
#[cfg(not(feature = "desktop"))]
pub type Rt = tauri::test::MockRuntime;

/// Bridges the pure `Emitter` trait to Tauri events.
#[derive(Clone)]
pub struct TauriEmitter(pub tauri::AppHandle<Rt>);

impl Emitter for TauriEmitter {
    fn emit(&self, event: &str, payload: Value) {
        let _ = self.0.emit(event, payload);
    }
}
