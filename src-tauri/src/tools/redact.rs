//! Permanent redaction by page flattening.
//!
//! Hiding text under a black box does not remove it from the file. So the webview (which already
//! renders pages with pdf.js) draws each affected page at high resolution with the black boxes burned
//! in and sends it here as a JPEG. We replace the page's content with that single image, delete its
//! annotations, and prune everything that is no longer referenced. The original text, fonts and
//! vector data of those pages no longer exist in the output. Trade-off: flattened pages are images
//! (run OCR afterwards to make them searchable again).
use crate::error::{AppError, AppResult};
use base64::Engine as _;
use lopdf::{dictionary, Document, Object, Stream};
use serde::Deserialize;
use std::io::Cursor;

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FlattenPage {
    pub page: u32,
    /// base64 JPEG (data-URL prefix allowed), rendered with rotation 0 so it matches `view`.
    pub jpeg: String,
    /// pdf.js `page.view`: [x0, y0, x1, y1] in user space, where the image is placed.
    pub view: [f64; 4],
}

pub fn flatten_pages(doc: &mut Document, pages: &[FlattenPage], strip_bookmarks: bool) -> AppResult<usize> {
    if pages.is_empty() {
        return Err(AppError::msg("No redacted pages were provided."));
    }
    let page_ids = doc.get_pages();
    for fp in pages {
        let page_id = *page_ids.get(&fp.page).ok_or_else(|| AppError::msg(format!("Page {} does not exist.", fp.page)))?;
        let b64 = fp.jpeg.split_once(',').map(|(_, b)| b).unwrap_or(&fp.jpeg);
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|e| AppError::msg(format!("Page {} image is not valid base64: {e}", fp.page)))?;
        let decoded = image::ImageReader::new(Cursor::new(&bytes))
            .with_guessed_format()?
            .decode()
            .map_err(|e| AppError::msg(format!("Page {} image could not be read: {e}", fp.page)))?;
        if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
            return Err(AppError::msg(format!("Page {} image must be a JPEG.", fp.page)));
        }
        let (w, h) = (decoded.width(), decoded.height());
        let space = if decoded.color().channel_count() >= 3 { "DeviceRGB" } else { "DeviceGray" };
        let img_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject", "Subtype" => "Image", "Width" => w as i64, "Height" => h as i64,
                "ColorSpace" => space, "BitsPerComponent" => 8, "Filter" => "DCTDecode",
            },
            bytes,
        ));
        let v = [fp.view[0].min(fp.view[2]), fp.view[1].min(fp.view[3]), fp.view[0].max(fp.view[2]), fp.view[1].max(fp.view[3])];
        let content = format!("q {} 0 0 {} {} {} cm /Im0 Do Q\n", v[2] - v[0], v[3] - v[1], v[0], v[1]);
        let content_id = doc.add_object(Stream::new(dictionary! {}, content.into_bytes()));
        let d = doc.get_dictionary_mut(page_id)?;
        d.set("Contents", content_id);
        d.set("Resources", dictionary! { "XObject" => dictionary! { "Im0" => img_id } });
        for k in ["Annots", "Thumb", "PieceInfo", "Metadata", "AA", "StructParents", "B"] {
            d.remove(k.as_bytes());
        }
        // The image replaces the whole (unrotated) view; make sure the page displays upright.
        d.set("Rotate", 0);
        d.set("MediaBox", Object::Array(v.iter().map(|n| Object::Real(*n as f32)).collect()));
        d.remove(b"CropBox");
    }
    if strip_bookmarks {
        doc.catalog_mut()?.remove(b"Outlines");
    }
    doc.prune_objects();
    doc.compress();
    Ok(pages.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::testutil::make_pdf;

    fn jpeg_b64() -> String {
        let img = image::RgbImage::from_pixel(60, 80, image::Rgb([255, 255, 255]));
        let mut buf = Cursor::new(vec![]);
        image::DynamicImage::ImageRgb8(img).write_to(&mut buf, image::ImageFormat::Jpeg).unwrap();
        base64::engine::general_purpose::STANDARD.encode(buf.into_inner())
    }

    #[test]
    fn original_text_is_gone_from_the_file() {
        let mut doc = make_pdf(&["TOPSECRET-4111", "public text"]);
        flatten_pages(&mut doc, &[FlattenPage { page: 1, jpeg: jpeg_b64(), view: [0.0, 0.0, 612.0, 792.0] }], true).unwrap();
        let mut buf = vec![];
        doc.save_to(&mut buf).unwrap();
        assert!(!String::from_utf8_lossy(&buf).contains("TOPSECRET"));
        let re = Document::load_mem(&buf).unwrap();
        assert_eq!(re.get_pages().len(), 2);
        assert!(re.extract_text(&[2]).unwrap().contains("public text"), "untouched pages keep their text");
        assert!(!re.extract_text(&[1]).unwrap().contains("TOPSECRET"));
    }

    #[test]
    fn rejects_non_jpeg() {
        let mut doc = make_pdf(&["x"]);
        let img = image::RgbImage::from_pixel(4, 4, image::Rgb([0, 0, 0]));
        let mut buf = Cursor::new(vec![]);
        image::DynamicImage::ImageRgb8(img).write_to(&mut buf, image::ImageFormat::Png).unwrap();
        let png = base64::engine::general_purpose::STANDARD.encode(buf.into_inner());
        assert!(flatten_pages(&mut doc, &[FlattenPage { page: 1, jpeg: png, view: [0.0, 0.0, 10.0, 10.0] }], false).is_err());
    }
}
