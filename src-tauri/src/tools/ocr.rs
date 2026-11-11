//! OCR job: the webview renders each page (pdf.js) and sends it here one at a time. We clean the image,
//! run Tesseract to produce a one-page "sandwich" PDF (image + invisible text layer), keep it in memory,
//! and on finish concatenate the pages. Without Tesseract the same pipeline still outputs cleaned pages
//! (no text layer) so scan cleanup works on its own.
use super::external::{self, Tool};
use super::scan::{self, CleanOptions};
use crate::error::{AppError, AppResult};
use crate::pdf::merge::concat;
use base64::Engine as _;
use serde::Serialize;
use std::collections::BTreeMap;
use std::time::Duration;

#[derive(Default)]
pub struct OcrJob {
    pub pages: BTreeMap<u32, Vec<u8>>, // page number → one-page PDF bytes
    pub ocr_pages: u32,
    pub skews: Vec<(u32, f32)>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OcrPageResult {
    pub page: u32,
    pub skew_corrected: f32,
    pub text_layer: bool,
}

pub struct PageInput<'a> {
    pub page: u32,
    pub image_b64: &'a str,
    pub dpi: f64,
    pub language: &'a str,
    pub clean: &'a CleanOptions,
    pub run_clean: bool,
    pub tesseract: Option<&'a str>,
}

pub async fn process_page(job: &mut OcrJob, input: PageInput<'_>) -> AppResult<OcrPageResult> {
    let b64 = input.image_b64.split_once(',').map(|(_, b)| b).unwrap_or(input.image_b64);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|e| AppError::msg(format!("Page image is not valid base64: {e}")))?;
    let clean_opts = input.clean.clone();
    let run_clean = input.run_clean;
    // Image work is CPU-heavy: keep it off the async executor.
    let (jpeg, w, h, skew) = tokio::task::spawn_blocking(move || -> AppResult<(Vec<u8>, u32, u32, f32)> {
        let img = image::load_from_memory(&bytes).map_err(|e| AppError::msg(format!("Could not read page image: {e}")))?;
        let (gray, skew) = if run_clean {
            let c = scan::clean(&img, &clean_opts);
            (c.image, c.skew_corrected)
        } else {
            (img.to_luma8(), 0.0)
        };
        let (w, h) = gray.dimensions();
        Ok((scan::encode_jpeg(&gray, 85)?, w, h, skew))
    })
    .await??;

    let mut text_layer = false;
    let page_pdf_bytes = match input.tesseract {
        Some(bin) => {
            let dir = std::env::temp_dir().join(format!("vellum-ocr-{}", uuid::Uuid::new_v4()));
            tokio::fs::create_dir_all(&dir).await?;
            let img_path = dir.join("page.jpg");
            tokio::fs::write(&img_path, &jpeg).await?;
            let base = dir.join("out");
            let args = vec![
                img_path.to_string_lossy().to_string(),
                base.to_string_lossy().to_string(),
                "-l".into(),
                input.language.to_string(),
                "--dpi".into(),
                format!("{}", input.dpi.round() as u32),
                "pdf".into(),
            ];
            let res = external::run(bin, &args, Duration::from_secs(180)).await;
            let out = match res {
                Ok(_) => tokio::fs::read(dir.join("out.pdf")).await.ok(),
                Err(e) => {
                    let _ = tokio::fs::remove_dir_all(&dir).await;
                    return Err(e);
                }
            };
            let _ = tokio::fs::remove_dir_all(&dir).await;
            match out {
                Some(b) => {
                    text_layer = true;
                    job.ocr_pages += 1;
                    b
                }
                None => return Err(AppError::msg("Tesseract finished but produced no PDF.")),
            }
        }
        None => {
            let mut d = scan::page_pdf(jpeg, w, h, input.dpi);
            let mut buf = vec![];
            d.save_to(&mut buf)?;
            buf
        }
    };
    job.pages.insert(input.page, page_pdf_bytes);
    job.skews.push((input.page, skew));
    Ok(OcrPageResult { page: input.page, skew_corrected: skew, text_layer })
}

pub fn finish(job: OcrJob) -> AppResult<lopdf::Document> {
    if job.pages.is_empty() {
        return Err(AppError::msg("No pages were processed."));
    }
    let docs: Vec<lopdf::Document> = job.pages.into_values().map(|b| lopdf::Document::load_mem(&b).map_err(AppError::from)).collect::<AppResult<_>>()?;
    concat(docs)
}

pub fn tesseract_path(configured: Option<&str>) -> Option<String> {
    external::find(Tool::Tesseract, configured)
}
