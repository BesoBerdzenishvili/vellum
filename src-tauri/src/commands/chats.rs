//! Saved chats: list, open, save, delete, and the auto-delete setting. The storage rules live in `crate::chats`.
use crate::chats::{self, ChatMeta, ChatRecord};
use crate::error::AppResult;
use crate::settings::Settings;
use crate::state::AppState;
use serde::Serialize;
use tauri::State;

#[tauri::command]
pub async fn chat_list(state: State<'_, AppState>) -> AppResult<Vec<ChatMeta>> {
    let dir = chats::dir(&state.data_dir);
    Ok(tokio::task::spawn_blocking(move || chats::list(&dir)).await?)
}

#[tauri::command]
pub async fn chat_load(state: State<'_, AppState>, id: String) -> AppResult<ChatRecord> {
    let dir = chats::dir(&state.data_dir);
    tokio::task::spawn_blocking(move || chats::load(&dir, &id)).await?
}

#[tauri::command]
pub async fn chat_save(state: State<'_, AppState>, record: ChatRecord) -> AppResult<()> {
    let dir = chats::dir(&state.data_dir);
    tokio::task::spawn_blocking(move || chats::save(&dir, &record)).await?
}

#[tauri::command]
pub async fn chat_delete(state: State<'_, AppState>, ids: Vec<String>) -> AppResult<usize> {
    let dir = chats::dir(&state.data_dir);
    Ok(tokio::task::spawn_blocking(move || chats::delete(&dir, &ids)).await?)
}

#[tauri::command]
pub async fn chat_delete_all(state: State<'_, AppState>) -> AppResult<usize> {
    let dir = chats::dir(&state.data_dir);
    Ok(tokio::task::spawn_blocking(move || chats::delete_all(&dir)).await?)
}

/// How many chats an auto-delete of `days` days would remove right now (pinned chats are never counted).
#[tauri::command]
pub async fn chat_count_older(state: State<'_, AppState>, days: u32) -> AppResult<usize> {
    let dir = chats::dir(&state.data_dir);
    Ok(tokio::task::spawn_blocking(move || chats::older_ids(&dir, days, chats::now_ms()).len()).await?)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetentionResult {
    pub settings: Settings,
    pub removed: usize,
}

/// Save the auto-delete setting (0 = keep forever) and apply it now.
#[tauri::command]
pub async fn set_chat_retention(state: State<'_, AppState>, days: u32) -> AppResult<RetentionResult> {
    let settings = state.update_settings(|s| s.chat_retention_days = days)?;
    let dir = chats::dir(&state.data_dir);
    let removed = tokio::task::spawn_blocking(move || chats::prune(&dir, days, chats::now_ms())).await?;
    Ok(RetentionResult { settings, removed })
}
