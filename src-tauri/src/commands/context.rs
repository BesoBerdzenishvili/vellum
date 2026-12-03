//! Commands behind "files in a chat": checking attached paths, scanning a folder, and reading a text file into the search index.
use super::ai::{index_pages, RagStatus};
use super::Rt;
use crate::context::{self, FolderScan};
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathInfo {
    pub path: String,
    pub exists: bool,
    pub is_dir: bool,
    pub size: u64,
    /// "pdf", "text" or "image" for files the assistant can read.
    pub kind: Option<&'static str>,
}

/// Does each attached path still exist? Used to mark chips "missing" when a file was moved.
#[tauri::command]
pub async fn path_info(paths: Vec<String>) -> AppResult<Vec<PathInfo>> {
    Ok(paths
        .into_iter()
        .map(|p| {
            let path = Path::new(&p);
            let meta = std::fs::metadata(path).ok();
            PathInfo { exists: meta.is_some(), is_dir: meta.as_ref().map_or(false, |m| m.is_dir()), size: meta.as_ref().map_or(0, |m| m.len()), kind: context::kind_of(path), path: p }
        })
        .collect())
}

#[tauri::command]
pub async fn folder_scan(path: String) -> AppResult<FolderScan> {
    tokio::task::spawn_blocking(move || context::scan_folder(Path::new(&path))).await?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileIndexed {
    pub key: String,
    pub status: RagStatus,
}

/// Read a plain-text file and index it for search. PDFs are indexed from the webview (pdf.js) instead.
#[tauri::command]
pub async fn rag_index_file(app: AppHandle<Rt>, state: State<'_, AppState>, path: String) -> AppResult<FileIndexed> {
    let p = PathBuf::from(&path);
    if context::kind_of(&p) != Some("text") {
        return Err(AppError::msg("Only text files are read here."));
    }
    let key = super::pdf::pdf_fingerprint(path).await?;
    let existing = {
        let (app, key) = (app.clone(), key.clone());
        tokio::task::spawn_blocking(move || app.state::<AppState>().cached_index(&key)).await?
    };
    if let Some(ix) = existing {
        return Ok(FileIndexed { key, status: RagStatus { chunks: ix.chunks.len(), semantic: ix.vectors.is_some(), warning: None } });
    }
    let text = tokio::task::spawn_blocking(move || context::read_text(&p)).await??;
    let status = index_pages(&app, &state, key.clone(), vec![(0, text)]).await?;
    Ok(FileIndexed { key, status })
}
