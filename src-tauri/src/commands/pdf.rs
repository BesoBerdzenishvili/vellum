//! Document commands used by the viewer: byte-range reads, saving annotations, page organising,
//! redaction flattening, OCR jobs, comparison, and a generic runner for the backend tools.
use super::Rt as _Rt;
use crate::error::{AppError, AppResult};
use crate::pdf::annotate::{AnnotSpec, FormValue, LinkSpec};
use crate::pdf::outline::OutlineItem;
use crate::pdf::organize::{self, PageOp};
use crate::pdf::{self};
use crate::state::AppState;
use crate::tools::diff::{self, DiffReport};
use crate::tools::external::{self, Tool};
use crate::tools::ocr::{self, OcrJob, OcrPageResult, PageInput};
use crate::tools::redact::{self, FlattenPage};
use crate::tools::scan::CleanOptions;
use crate::tools::{self, ToolContext};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use tauri::ipc::Response;
use tauri::State;

#[allow(dead_code)]
type Rt = _Rt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStat {
    pub size: u64,
    pub modified_ms: u64,
}

#[tauri::command]
pub async fn pdf_stat(path: String) -> AppResult<FileStat> {
    let m = tokio::fs::metadata(&path).await.map_err(|e| AppError::msg(format!("Cannot open {path}: {e}")))?;
    let modified_ms = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0);
    Ok(FileStat { size: m.len(), modified_ms })
}

/// Read a slice of a file. pdf.js uses this as a range transport, so huge PDFs open without loading everything.
/// The answer has exactly `length` bytes, or this fails with a message (see `pdf::range`).
#[tauri::command]
pub async fn pdf_read_range(path: String, start: u64, length: u64) -> AppResult<Response> {
    let bytes = tokio::task::spawn_blocking(move || -> AppResult<Vec<u8>> {
        let mut f = std::fs::File::open(&path)?;
        let size = f.metadata()?.len();
        pdf::range::read_range_checked(&mut f, size, start, length)
    })
    .await??;
    Ok(Response::new(bytes))
}

/// A private copy of the file for this session (see `pdf::session`). Returns the copy's path.
#[tauri::command]
pub async fn pdf_session_base(state: State<'_, AppState>, path: String) -> AppResult<String> {
    let dir = state.cache_dir.join("sessions");
    tokio::task::spawn_blocking(move || -> AppResult<String> {
        let dest = pdf::session::new_copy(&dir, Path::new(&path)).map_err(|e| AppError::msg(format!("Could not prepare {path} for saving: {e}")))?;
        Ok(dest.to_string_lossy().into_owned())
    })
    .await?
}

/// Delete a session copy. Anything outside the sessions folder is left alone.
#[tauri::command]
pub async fn pdf_session_drop(state: State<'_, AppState>, path: String) -> AppResult<()> {
    let dir = state.cache_dir.join("sessions");
    tokio::task::spawn_blocking(move || -> AppResult<()> {
        let p = PathBuf::from(&path);
        if pdf::session::is_inside(&dir, &p) {
            let _ = std::fs::remove_file(p);
        }
        Ok(())
    })
    .await?
}

/// Stable id for a document's cached data (audio, index). Hash of size + first and last 4 MB: fast on big files.
#[tauri::command]
pub async fn pdf_fingerprint(path: String) -> AppResult<String> {
    tokio::task::spawn_blocking(move || -> AppResult<String> {
        const EDGE: u64 = 4 * 1024 * 1024;
        let mut f = std::fs::File::open(&path)?;
        let size = f.metadata()?.len();
        let mut h = Sha256::new();
        h.update(size.to_le_bytes());
        let mut buf = vec![0u8; EDGE.min(size) as usize];
        f.read_exact(&mut buf)?;
        h.update(&buf);
        if size > EDGE {
            f.seek(SeekFrom::Start(size - EDGE.min(size)))?;
            let mut tail = vec![0u8; EDGE.min(size) as usize];
            f.read_exact(&mut tail)?;
            h.update(&tail);
        }
        Ok(hex::encode(&h.finalize()[..16]))
    })
    .await?
}

/// Suggest a non-clashing output path next to the source (for Save a copy).
#[tauri::command]
pub fn sibling_path(path: String, suffix: String) -> String {
    pdf::sibling_output(Path::new(&path), &suffix).to_string_lossy().to_string()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveResult {
    pub output_path: String,
    pub written: usize,
}

/// Write the user's annotations, signatures and form values into the PDF, together with any page changes, outline and
/// contents links. `ops` is the page list as the reader shows it (null leaves the pages alone); `outline` null leaves the
/// outline alone and `[]` removes it. Pages are applied first, so marks, links and outline entries use the numbers you see.
/// If `output_path` equals `path` the original is replaced atomically (temp file, then rename). No backup copy is made.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn pdf_save_annotations(
    path: String,
    output_path: String,
    annots: Vec<AnnotSpec>,
    forms: Vec<FormValue>,
    ops: Option<Vec<PageOp>>,
    outline: Option<Vec<OutlineItem>>,
    links: Vec<LinkSpec>,
) -> AppResult<SaveResult> {
    tokio::task::spawn_blocking(move || -> AppResult<SaveResult> {
        let (src, out) = (PathBuf::from(&path), PathBuf::from(&output_path));
        let mut doc = pdf::load(&src)?;
        let written = pdf::apply_edits(&mut doc, &pdf::Edits { annots: &annots, forms: &forms, ops: ops.as_deref(), outline: outline.as_deref(), links: &links })?;
        write_output(&mut doc, &src, &out)?;
        Ok(SaveResult { output_path, written })
    })
    .await?
}

/// Write `doc` to `out`. When `out` is the source file it is replaced atomically, so a failed write leaves the original intact.
fn write_output(doc: &mut lopdf::Document, src: &Path, out: &Path) -> AppResult<()> {
    let same = out == src || std::fs::canonicalize(out).ok().zip(std::fs::canonicalize(src).ok()).map(|(a, b)| a == b).unwrap_or(false);
    // Replacing any existing file goes through a temporary file, so a failed write leaves it intact. Save writes from a
    // session copy (`pdf::session`), so `out` is usually not the source even when it is the file you are saving.
    if same || out.exists() {
        let tmp = PathBuf::from(format!("{}.saving", out.display()));
        pdf::save(doc, &tmp)?;
        std::fs::rename(&tmp, out)?;
    } else {
        pdf::save(doc, out)?;
    }
    Ok(())
}

/// Reorder / rotate / delete / duplicate pages (the page-organizer view).
#[tauri::command]
pub async fn pdf_organize(path: String, output_path: String, ops: Vec<PageOp>) -> AppResult<String> {
    tokio::task::spawn_blocking(move || -> AppResult<String> {
        let src = PathBuf::from(&path);
        let mut doc = pdf::load(&src)?;
        organize::organize(&mut doc, &ops)?;
        write_output(&mut doc, &src, Path::new(&output_path))?;
        Ok(output_path)
    })
    .await?
}

/// Replace redacted pages with burned-in images (see tools/redact.rs). Always writes a new file.
#[tauri::command]
pub async fn pdf_flatten_pages(path: String, output_path: String, pages: Vec<FlattenPage>, strip_bookmarks: bool) -> AppResult<SaveResult> {
    tokio::task::spawn_blocking(move || -> AppResult<SaveResult> {
        let src = PathBuf::from(&path);
        if Path::new(&output_path) == src {
            return Err("Redaction writes a new file; it never overwrites the original.".into());
        }
        let mut doc = pdf::load(&src)?;
        let n = redact::flatten_pages(&mut doc, &pages, strip_bookmarks)?;
        pdf::save(&mut doc, Path::new(&output_path))?;
        Ok(SaveResult { output_path, written: n })
    })
    .await?
}

#[derive(Deserialize)]
pub struct TextPages {
    pub pages: Vec<String>,
}

/// Word-level diff of two documents whose text the webview extracted with pdf.js.
#[tauri::command]
pub async fn compare_texts(a: TextPages, b: TextPages) -> AppResult<DiffReport> {
    tokio::task::spawn_blocking(move || diff::diff_pages(&a.pages, &b.pages)).await.map_err(AppError::from)
}

/// Run any backend tool from the UI with the same code path the agent uses.
#[tauri::command]
pub async fn run_tool(state: State<'_, AppState>, name: String, args: Value, doc_path: Option<String>) -> AppResult<Value> {
    let ctx = ToolContext { settings: state.settings(), doc_path };
    tools::run_backend(&name, args, &ctx).await
}

/// Open a link from the document in the default browser or mail app.
#[tauri::command]
pub async fn open_url(url: String) -> AppResult<()> {
    external::open_url(&url).map_err(AppError::from)
}

#[tauri::command]
pub async fn write_text_file(path: String, content: String) -> AppResult<()> {
    let ext = Path::new(&path).extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if !matches!(ext.as_str(), "txt" | "md" | "html" | "json") {
        return Err("Exports can only be saved as .txt, .md, .html or .json.".into());
    }
    tokio::fs::write(&path, content).await?;
    Ok(())
}

// ------------------------------------------------------------------ OCR / scan cleanup

#[tauri::command]
pub async fn ocr_start(state: State<'_, AppState>) -> AppResult<String> {
    let id = uuid::Uuid::new_v4().to_string();
    state.ocr_jobs.lock().await.insert(id.clone(), OcrJob::default());
    Ok(id)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrPageArgs {
    pub job_id: String,
    pub page: u32,
    /// base64 JPEG/PNG of the rendered page.
    pub image: String,
    pub dpi: f64,
    pub language: String,
    pub clean: bool,
    pub deskew: bool,
}

#[tauri::command]
pub async fn ocr_page(state: State<'_, AppState>, args: OcrPageArgs) -> AppResult<OcrPageResult> {
    let settings = state.settings();
    let tess = ocr::tesseract_path(settings.runtime.tesseract.as_deref());
    let opts = CleanOptions { deskew: args.deskew, flatten_background: args.clean, ..Default::default() };
    // Take the job out of the map while working so other jobs are not blocked.
    let mut job = state.ocr_jobs.lock().await.remove(&args.job_id).ok_or_else(|| AppError::msg("Unknown OCR job."))?;
    let res = ocr::process_page(
        &mut job,
        PageInput { page: args.page, image_b64: &args.image, dpi: args.dpi, language: &args.language, clean: &opts, run_clean: args.clean || args.deskew, tesseract: tess.as_deref() },
    )
    .await;
    state.ocr_jobs.lock().await.insert(args.job_id, job);
    res
}

#[tauri::command]
pub async fn ocr_finish(state: State<'_, AppState>, job_id: String, output_path: String) -> AppResult<String> {
    let job = state.ocr_jobs.lock().await.remove(&job_id).ok_or_else(|| AppError::msg("Unknown OCR job."))?;
    tokio::task::spawn_blocking(move || -> AppResult<String> {
        let mut doc = ocr::finish(job)?;
        pdf::save(&mut doc, Path::new(&output_path))?;
        Ok(output_path)
    })
    .await?
}

#[tauri::command]
pub async fn ocr_cancel(state: State<'_, AppState>, job_id: String) -> AppResult<()> {
    state.ocr_jobs.lock().await.remove(&job_id);
    Ok(())
}

/// Is Tesseract available? The UI explains scan cleanup without it.
#[tauri::command]
pub fn ocr_available(state: State<'_, AppState>) -> bool {
    external::find(Tool::Tesseract, state.settings().runtime.tesseract.as_deref()).is_some()
}
