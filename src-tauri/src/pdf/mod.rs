//! PDF document operations built on lopdf. Every operation works on an in-memory `Document`
//! and callers write the result to a NEW file: originals are never overwritten.
pub mod annotate;
pub mod merge;
pub mod organize;
pub mod outline;
pub mod range;
pub mod session;

use crate::error::{AppError, AppResult};
use lopdf::{Document, Object, StringFormat};
use std::path::{Path, PathBuf};

/// Everything Save can write in one go.
pub struct Edits<'a> {
    pub annots: &'a [annotate::AnnotSpec],
    pub forms: &'a [annotate::FormValue],
    /// The page list as you see it. `None` leaves the pages as they are.
    pub ops: Option<&'a [organize::PageOp]>,
    /// `None` leaves the outline alone; `Some(&[])` removes it.
    pub outline: Option<&'a [outline::OutlineItem]>,
    pub links: &'a [annotate::LinkSpec],
}

/// Pages first (so marks, links and outline entries can use the numbers you see), then marks, links, outline.
/// Returns how many annotations were written.
pub fn apply_edits(doc: &mut Document, e: &Edits) -> AppResult<usize> {
    if let Some(ops) = e.ops {
        organize::organize(doc, ops)?;
    }
    let written = annotate::apply(doc, e.annots, e.forms)?;
    annotate::add_links(doc, e.links)?;
    if let Some(items) = e.outline {
        outline::write_outline(doc, items)?;
    }
    Ok(written)
}

pub fn load(path: &Path) -> AppResult<Document> {
    let doc = Document::load(path)?;
    if doc.is_encrypted() {
        return Err(AppError::msg(
            "This PDF is password-protected. Decryption is not supported yet; remove the password first (for example with qpdf --decrypt).",
        ));
    }
    Ok(doc)
}

pub fn save(doc: &mut Document, path: &Path) -> AppResult<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    doc.save(path)?;
    Ok(())
}

/// `report.pdf` + `sanitized` → `report.sanitized.pdf` (or `report.sanitized-2.pdf` if taken).
pub fn sibling_output(source: &Path, suffix: &str) -> PathBuf {
    let stem = source.file_stem().and_then(|s| s.to_str()).unwrap_or("document");
    let dir = source.parent().unwrap_or_else(|| Path::new("."));
    let mut candidate = dir.join(format!("{stem}.{suffix}.pdf"));
    let mut n = 2;
    while candidate.exists() {
        candidate = dir.join(format!("{stem}.{suffix}-{n}.pdf"));
        n += 1;
    }
    candidate
}

/// PDF text string: PDFDocEncoding-compatible ASCII as-is, otherwise UTF-16BE with BOM.
pub fn text_string(s: &str) -> Object {
    if s.is_ascii() {
        Object::String(s.as_bytes().to_vec(), StringFormat::Literal)
    } else {
        let mut bytes = vec![0xFE, 0xFF];
        for u in s.encode_utf16() {
            bytes.extend_from_slice(&u.to_be_bytes());
        }
        Object::String(bytes, StringFormat::Hexadecimal)
    }
}

/// Parse page selections like "1-3, 5, 8-" (1-based, inclusive, open end allowed).
/// Order is preserved and duplicates are kept: "3,1,3" gives [3,1,3].
pub fn parse_ranges(spec: &str, total: u32) -> AppResult<Vec<u32>> {
    let mut out = vec![];
    for part in spec.split(',').map(str::trim).filter(|p| !p.is_empty()) {
        let (a, b) = match part.split_once('-') {
            Some((a, b)) => {
                let a = if a.trim().is_empty() { 1 } else { a.trim().parse::<u32>().map_err(|_| bad(part))? };
                let b = if b.trim().is_empty() { total } else { b.trim().parse::<u32>().map_err(|_| bad(part))? };
                (a, b)
            }
            None => {
                let n = part.parse::<u32>().map_err(|_| bad(part))?;
                (n, n)
            }
        };
        if a == 0 || b == 0 || a > total || b > total || a > b {
            return Err(AppError::msg(format!("Page range \"{part}\" is outside 1–{total}.")));
        }
        out.extend(a..=b);
    }
    if out.is_empty() {
        return Err(AppError::msg("No pages selected."));
    }
    Ok(out)
}

fn bad(part: &str) -> AppError {
    AppError::msg(format!("\"{part}\" is not a page or page range. Use forms like 1-3, 5, 8-."))
}

/// Copy attributes that pages may inherit from ancestors (Resources, MediaBox, CropBox, Rotate)
/// onto each page, so pages can be moved between page trees and documents safely.
pub fn materialize_inherited(doc: &mut Document) -> AppResult<()> {
    const KEYS: [&[u8]; 4] = [b"Resources", b"MediaBox", b"CropBox", b"Rotate"];
    let pages: Vec<_> = doc.page_iter().collect();
    for page_id in pages {
        let mut found: Vec<(&[u8], Object)> = vec![];
        let mut cursor = doc.get_dictionary(page_id)?.get(b"Parent").and_then(Object::as_reference).ok();
        let own = doc.get_dictionary(page_id)?.clone();
        let mut hops = 0;
        while let Some(pid) = cursor {
            hops += 1;
            if hops > 64 {
                break; // malformed cyclic tree
            }
            let Ok(d) = doc.get_dictionary(pid) else { break };
            for k in KEYS {
                if !own.has(k) && !found.iter().any(|(fk, _)| *fk == k) {
                    if let Ok(v) = d.get(k) {
                        found.push((k, v.clone()));
                    }
                }
            }
            cursor = d.get(b"Parent").and_then(Object::as_reference).ok();
        }
        if !found.is_empty() {
            let d = doc.get_dictionary_mut(page_id)?;
            for (k, v) in found {
                d.set(k.to_vec(), v);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
pub mod testutil {
    use lopdf::content::{Content, Operation};
    use lopdf::{dictionary, Document, Object, Stream};

    /// Build a small valid PDF where page N contains the text `page_texts[N]`.
    pub fn make_pdf(page_texts: &[&str]) -> Document {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
        let resources_id = doc.add_object(dictionary! { "Font" => dictionary! { "F1" => font_id } });
        let mut kids = vec![];
        for t in page_texts {
            let content = Content {
                operations: vec![
                    Operation::new("BT", vec![]),
                    Operation::new("Tf", vec!["F1".into(), 24.into()]),
                    Operation::new("Td", vec![72.into(), 700.into()]),
                    Operation::new("Tj", vec![Object::string_literal(*t)]),
                    Operation::new("ET", vec![]),
                ],
            };
            let content_id = doc.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
            let page_id = doc.add_object(dictionary! {
                "Type" => "Page", "Parent" => pages_id, "Contents" => content_id,
                "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            });
            kids.push(page_id.into());
        }
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages", "Kids" => kids, "Count" => page_texts.len() as i64, "Resources" => resources_id,
            }),
        );
        let catalog_id = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog_id);
        doc
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges() {
        assert_eq!(parse_ranges("1-3, 5, 8-", 9).unwrap(), vec![1, 2, 3, 5, 8, 9]);
        assert_eq!(parse_ranges("3,1,3", 5).unwrap(), vec![3, 1, 3]);
        assert!(parse_ranges("0", 5).is_err());
        assert!(parse_ranges("2-9", 5).is_err());
        assert!(parse_ranges("a", 5).is_err());
        assert!(parse_ranges("", 5).is_err());
    }

    #[test]
    fn text_string_encodes_unicode() {
        match text_string("გამარჯობა") {
            Object::String(b, _) => assert_eq!(&b[..2], &[0xFE, 0xFF]),
            _ => panic!(),
        }
    }

    #[test]
    fn inherited_resources_are_copied_to_pages() {
        let mut doc = testutil::make_pdf(&["a", "b"]);
        materialize_inherited(&mut doc).unwrap();
        for (_, id) in doc.get_pages() {
            assert!(doc.get_dictionary(id).unwrap().has(b"Resources"));
        }
    }
}

#[cfg(test)]
mod edit_tests {
    use super::*;
    use crate::pdf::annotate::{AnnotSpec, LinkSpec};
    use crate::pdf::organize::PageOp;
    use crate::pdf::outline::OutlineItem;
    use crate::pdf::testutil::make_pdf;
    use lopdf::Object;

    #[test]
    fn pages_then_marks_links_and_outline_use_the_new_numbers() {
        let mut doc = make_pdf(&["one", "two", "three"]);
        // The reader shows: page 3, page 1, page 1 again (a copy), rotated.
        let ops = [PageOp { source: 3, rotate: 0 }, PageOp { source: 1, rotate: 90 }, PageOp { source: 1, rotate: 0 }];
        let annots = [AnnotSpec::Note { page: 2, x: 100.0, y: 100.0, contents: "on the rotated copy".into(), color: [1.0, 0.9, 0.2] }];
        let links = [LinkSpec { page: 1, rect: [72.0, 700.0, 200.0, 720.0], target: 3 }];
        let outline = [OutlineItem { title: "Start".into(), page: Some(1), children: vec![] }];
        let n = apply_edits(&mut doc, &Edits { annots: &annots, forms: &[], ops: Some(&ops), outline: Some(&outline), links: &links }).unwrap();
        assert_eq!(n, 1);

        let mut buf = vec![];
        doc.save_to(&mut buf).unwrap();
        let re = Document::load_mem(&buf).unwrap();
        let pages = re.get_pages();
        assert_eq!(pages.len(), 3);
        assert_eq!(re.extract_text(&[1]).unwrap().trim(), "three");
        assert_eq!(re.extract_text(&[2]).unwrap().trim(), "one");
        assert_eq!(re.get_dictionary(pages[&2]).unwrap().get(b"Rotate").unwrap().as_i64().unwrap(), 90);

        // The note is on the second page only, not on its copy.
        let annots_of = |n: u32| re.get_dictionary(pages[&n]).unwrap().get(b"Annots").ok().and_then(|a| a.as_array().ok()).map(|a| a.len()).unwrap_or(0);
        assert_eq!((annots_of(1), annots_of(2), annots_of(3)), (1, 1, 0)); // page 1 holds the link, page 2 the note

        // The link on page 1 jumps to the third page.
        let a = re.get_dictionary(pages[&1]).unwrap().get(b"Annots").unwrap().as_array().unwrap()[0].as_reference().unwrap();
        let link = re.get_dictionary(a).unwrap();
        assert_eq!(link.get(b"Subtype").unwrap().as_name().unwrap(), b"Link");
        assert_eq!(link.get(b"Dest").unwrap().as_array().unwrap()[0].as_reference().unwrap(), pages[&3]);

        let root = re.catalog().unwrap().get(b"Outlines").unwrap().as_reference().unwrap();
        let first = re.get_dictionary(root).unwrap().get(b"First").unwrap().as_reference().unwrap();
        assert!(matches!(re.get_dictionary(first).unwrap().get(b"Dest").unwrap(), Object::Array(_)));
    }

    #[test]
    fn a_missing_link_target_is_a_clear_error() {
        let mut doc = make_pdf(&["one"]);
        let links = [LinkSpec { page: 1, rect: [0.0, 0.0, 10.0, 10.0], target: 9 }];
        let err = apply_edits(&mut doc, &Edits { annots: &[], forms: &[], ops: None, outline: None, links: &links }).unwrap_err();
        assert!(err.to_string().contains("target page 9"));
    }
}
