//! File-size optimisation, web linearisation and PDF/A conversion.
//!
//! Built in (no external programs): drop unreferenced objects, Flate-compress raw streams, and
//! re-encode JPEG images at a lower quality / smaller size.
//! With Ghostscript: font subsetting, downsampling of every image type, PDF/A conversion.
//! With qpdf: linearisation (fast web view) and object-stream packing.
use super::external::{self, Tool};
use super::pdfutil::resolve_obj;
use crate::error::{AppError, AppResult};
use lopdf::{Document, Object, ObjectId};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Level {
    /// Visually lossless.
    Low,
    /// Good for sharing by email.
    Medium,
    /// Smallest file; text stays sharp, photos soften.
    High,
}

impl Level {
    fn jpeg(self) -> (u8, u32) {
        // (quality, longest side in pixels)
        match self {
            Level::Low => (88, 4000),
            Level::Medium => (72, 2000),
            Level::High => (55, 1400),
        }
    }
    fn gs_preset(self) -> &'static str {
        match self {
            Level::Low => "/printer",
            Level::Medium => "/ebook",
            Level::High => "/screen",
        }
    }
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct OptimizeReport {
    pub images_recompressed: u32,
    pub images_skipped: u32,
    pub objects_removed: usize,
    pub image_bytes_saved: u64,
}

pub fn optimize_builtin(doc: &mut Document, level: Level, recompress_images: bool) -> AppResult<OptimizeReport> {
    let mut rep = OptimizeReport::default();
    if recompress_images {
        let ids: Vec<ObjectId> = doc.objects.iter().filter(|(_, o)| is_dct_image(o)).map(|(id, _)| *id).collect();
        let (quality, max_side) = level.jpeg();
        for id in ids {
            match recompress_jpeg(doc, id, quality, max_side) {
                Ok(Some(saved)) => {
                    rep.images_recompressed += 1;
                    rep.image_bytes_saved += saved;
                }
                _ => rep.images_skipped += 1,
            }
        }
    }
    rep.objects_removed = doc.prune_objects().len();
    doc.compress();
    Ok(rep)
}

fn filter_is_dct(s: &lopdf::Stream) -> bool {
    match s.dict.get(b"Filter") {
        Ok(Object::Name(n)) => n == b"DCTDecode",
        Ok(Object::Array(a)) => a.len() == 1 && matches!(&a[0], Object::Name(n) if n == b"DCTDecode"),
        _ => false,
    }
}

fn is_dct_image(o: &Object) -> bool {
    match o {
        Object::Stream(s) => s.dict.get(b"Subtype").and_then(Object::as_name).map(|n| n == b"Image").unwrap_or(false) && filter_is_dct(s),
        _ => false,
    }
}

fn colorspace_components(doc: &Document, s: &lopdf::Stream) -> Option<usize> {
    match resolve_obj(doc, s.dict.get(b"ColorSpace").ok()?) {
        Object::Name(n) if n == b"DeviceRGB" => Some(3),
        Object::Name(n) if n == b"DeviceGray" => Some(1),
        Object::Array(a) if matches!(a.first(), Some(Object::Name(n)) if n == b"ICCBased") => {
            let profile = resolve_obj(doc, a.get(1)?);
            profile.as_stream().ok()?.dict.get(b"N").and_then(Object::as_i64).ok().map(|n| n as usize)
        }
        _ => None,
    }
}

/// Returns bytes saved when the image was replaced.
fn recompress_jpeg(doc: &mut Document, id: ObjectId, quality: u8, max_side: u32) -> AppResult<Option<u64>> {
    let (data, comps) = {
        let Object::Stream(s) = doc.get_object(id)? else { return Ok(None) };
        // Masks, decode arrays and stencil images carry meaning in their exact sample values.
        if s.dict.has(b"Decode") || s.dict.has(b"ImageMask") || s.dict.has(b"Mask") {
            return Ok(None);
        }
        let Some(comps) = colorspace_components(doc, s) else { return Ok(None) };
        (s.content.clone(), comps)
    };
    let img = match image::load_from_memory_with_format(&data, image::ImageFormat::Jpeg) {
        Ok(i) => i,
        Err(_) => return Ok(None),
    };
    if img.color().channel_count() as usize != comps {
        return Ok(None);
    }
    let img = if img.width().max(img.height()) > max_side {
        img.resize(max_side, max_side, image::imageops::FilterType::Lanczos3)
    } else {
        img
    };
    let (w, h) = (img.width(), img.height());
    let mut out = vec![];
    let enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality);
    let ok = if comps == 1 { img.to_luma8().write_with_encoder(enc) } else { img.to_rgb8().write_with_encoder(enc) };
    if ok.is_err() || (out.len() as f64) > data.len() as f64 * 0.95 {
        return Ok(None); // not worth it
    }
    let saved = (data.len() - out.len()) as u64;
    if let Object::Stream(s) = doc.get_object_mut(id)? {
        s.set_content(out);
        s.dict.set("Width", w as i64);
        s.dict.set("Height", h as i64);
    }
    Ok(Some(saved))
}

fn run_args(args: &[&str], extra: &[String]) -> Vec<String> {
    args.iter().map(|s| s.to_string()).chain(extra.iter().cloned()).collect()
}

fn path_str(p: &Path) -> String {
    p.to_string_lossy().to_string()
}

pub async fn ghostscript_optimize(gs_configured: Option<&str>, input: &Path, output: &Path, level: Level) -> AppResult<()> {
    let gs = external::require(Tool::Ghostscript, gs_configured)?;
    let out_arg = format!("-sOutputFile={}", path_str(output));
    let preset = format!("-dPDFSETTINGS={}", level.gs_preset());
    let args = run_args(
        &["-sDEVICE=pdfwrite", "-dCompatibilityLevel=1.6", &preset, "-dNOPAUSE", "-dBATCH", "-dQUIET", "-dSubsetFonts=true", "-dCompressFonts=true", &out_arg],
        &[path_str(input)],
    );
    external::run(&gs, &args, Duration::from_secs(600)).await?;
    Ok(())
}

pub async fn linearize(qpdf_configured: Option<&str>, input: &Path, output: &Path) -> AppResult<()> {
    let q = external::require(Tool::Qpdf, qpdf_configured)?;
    let args = run_args(&["--linearize", "--object-streams=generate", "--recompress-flate"], &[path_str(input), path_str(output)]);
    external::run(&q, &args, Duration::from_secs(300)).await?;
    Ok(())
}

/// Ghostscript's own PDFA_def.ps lives in <gs>/lib. Returns its path if it can be found.
fn find_pdfa_def(gs_bin: &str) -> Option<PathBuf> {
    let bin = Path::new(gs_bin);
    let root = bin.parent()?.parent()?;
    let candidates = [root.join("lib").join("PDFA_def.ps"), root.join("share").join("ghostscript").join("lib").join("PDFA_def.ps")];
    for c in candidates {
        if c.is_file() {
            return Some(c);
        }
    }
    // Linux layouts: /usr/share/ghostscript/<version>/lib/PDFA_def.ps
    for base in ["/usr/share/ghostscript", "/usr/local/share/ghostscript"] {
        if let Ok(rd) = std::fs::read_dir(base) {
            for e in rd.filter_map(|e| e.ok()) {
                let p = e.path().join("lib").join("PDFA_def.ps");
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    None
}

/// Convert to PDF/A-2b. The result is NOT validated; use veraPDF if you need certification.
pub async fn to_pdfa(gs_configured: Option<&str>, input: &Path, output: &Path) -> AppResult<()> {
    let gs = external::require(Tool::Ghostscript, gs_configured)?;
    let def = find_pdfa_def(&gs).ok_or_else(|| AppError::Unavailable("Ghostscript's PDFA_def.ps was not found next to the Ghostscript install.".into()))?;
    let out_arg = format!("-sOutputFile={}", path_str(output));
    let args = run_args(
        &["-dPDFA=2", "-dBATCH", "-dNOPAUSE", "-dQUIET", "-dNOOUTERSAVE", "-sColorConversionStrategy=UseDeviceIndependentColor", "-sDEVICE=pdfwrite", "-dPDFACompatibilityPolicy=1", &out_arg],
        &[path_str(&def), path_str(input)],
    );
    external::run(&gs, &args, Duration::from_secs(600)).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{dictionary, Stream};

    fn big_jpeg_pdf() -> (Document, usize) {
        // Noisy 1200×900 RGB image: compresses poorly at high quality, so recompression has room to work.
        let mut img = image::RgbImage::new(1200, 900);
        let mut seed = 12345u32;
        for p in img.pixels_mut() {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let n = (seed >> 24) as u8;
            *p = image::Rgb([n / 2 + 60, 128u8.saturating_add(n / 4), 255 - n / 3]);
        }
        let mut jpeg = vec![];
        img.write_with_encoder(image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 98)).unwrap();
        let size = jpeg.len();

        let mut doc = crate::pdf::testutil::make_pdf(&["pic"]);
        let img_id = doc.add_object(Stream::new(
            dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 1200, "Height" => 900, "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8, "Filter" => "DCTDecode" },
            jpeg,
        ));
        let page = doc.get_pages()[&1];
        doc.get_dictionary_mut(page).unwrap().set("Resources", dictionary! { "XObject" => dictionary! { "Im0" => img_id } });
        (doc, size)
    }

    #[test]
    fn recompresses_jpegs_and_keeps_the_file_valid() {
        let (mut doc, original) = big_jpeg_pdf();
        let rep = optimize_builtin(&mut doc, Level::High, true).unwrap();
        assert_eq!(rep.images_recompressed, 1);
        assert!(rep.image_bytes_saved as usize > original / 3, "saved {} of {}", rep.image_bytes_saved, original);
        let mut buf = vec![];
        doc.save_to(&mut buf).unwrap();
        let re = Document::load_mem(&buf).unwrap();
        assert_eq!(re.get_pages().len(), 1);
        let (_, obj) = re.objects.iter().find(|(_, o)| is_dct_image(o)).unwrap();
        let s = obj.as_stream().unwrap();
        assert!(s.dict.get(b"Width").unwrap().as_i64().unwrap() <= 1400);
        image::load_from_memory_with_format(&s.content, image::ImageFormat::Jpeg).unwrap();
    }

    #[test]
    fn skips_when_disabled() {
        let (mut doc, _) = big_jpeg_pdf();
        assert_eq!(optimize_builtin(&mut doc, Level::High, false).unwrap().images_recompressed, 0);
    }

    #[tokio::test]
    async fn qpdf_linearizes_when_available() {
        let Some(q) = external::find(Tool::Qpdf, None) else { return };
        let dir = std::env::temp_dir().join(format!("vellum-lin-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let (inp, out) = (dir.join("in.pdf"), dir.join("out.pdf"));
        crate::pdf::testutil::make_pdf(&["a", "b", "c"]).save(&inp).unwrap();
        linearize(Some(&q), &inp, &out).await.unwrap();
        let bytes = std::fs::read(&out).unwrap();
        assert!(String::from_utf8_lossy(&bytes[..1024.min(bytes.len())]).contains("Linearized"));
        let _ = std::fs::remove_dir_all(dir);
    }
}
