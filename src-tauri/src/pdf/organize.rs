//! Reorder, rotate, delete, duplicate and extract pages. Split is "organize into a new document".
use super::materialize_inherited;
use crate::error::{AppError, AppResult};
use lopdf::{Document, Object};
use serde::Deserialize;
use std::collections::HashSet;

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PageOp {
    /// 1-based page number in the source document.
    pub source: u32,
    /// Extra clockwise rotation in degrees (multiple of 90).
    #[serde(default)]
    pub rotate: i32,
}

/// Replace the document's page list with `ops`, in order. Pages not listed are dropped;
/// a source page listed twice is duplicated.
pub fn organize(doc: &mut Document, ops: &[PageOp]) -> AppResult<()> {
    if ops.is_empty() {
        return Err(AppError::msg("A document needs at least one page."));
    }
    if ops.iter().any(|o| o.rotate % 90 != 0) {
        return Err(AppError::msg("Rotation must be a multiple of 90 degrees."));
    }
    materialize_inherited(doc)?;
    let pages = doc.get_pages();
    let pages_root = doc
        .catalog()?
        .get(b"Pages")
        .and_then(Object::as_reference)
        .map_err(|_| AppError::msg("Document has no page tree."))?;

    let mut used = HashSet::new();
    let mut kids: Vec<Object> = Vec::with_capacity(ops.len());
    for op in ops {
        let id = *pages
            .get(&op.source)
            .ok_or_else(|| AppError::msg(format!("Page {} does not exist (document has {}).", op.source, pages.len())))?;
        let target = if used.insert(id) {
            id
        } else {
            let copy = doc.get_object(id)?.clone();
            doc.add_object(copy)
        };
        let d = doc.get_dictionary_mut(target)?;
        d.set("Parent", pages_root);
        if op.rotate != 0 {
            let cur = d.get(b"Rotate").and_then(Object::as_i64).unwrap_or(0);
            d.set("Rotate", (cur + op.rotate as i64).rem_euclid(360));
        }
        kids.push(Object::Reference(target));
    }
    let count = kids.len() as i64;
    let root = doc.get_dictionary_mut(pages_root)?;
    root.set("Kids", kids);
    root.set("Count", count);
    doc.prune_objects();
    Ok(())
}

/// A new document containing only `pages` (in the given order).
pub fn extract(doc: &Document, pages: &[u32]) -> AppResult<Document> {
    let mut copy = doc.clone();
    let ops: Vec<PageOp> = pages.iter().map(|p| PageOp { source: *p, rotate: 0 }).collect();
    organize(&mut copy, &ops)?;
    Ok(copy)
}

/// Split into consecutive chunks of `every` pages.
pub fn split_every(doc: &Document, every: u32) -> AppResult<Vec<Document>> {
    if every == 0 {
        return Err(AppError::msg("Split size must be at least 1 page."));
    }
    let total = doc.get_pages().len() as u32;
    let mut out = vec![];
    let mut start = 1;
    while start <= total {
        let end = (start + every - 1).min(total);
        let pages: Vec<u32> = (start..=end).collect();
        out.push(extract(doc, &pages)?);
        start = end + 1;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::testutil::make_pdf;

    fn page_text(doc: &Document, n: u32) -> String {
        doc.extract_text(&[n]).unwrap().trim().to_string()
    }

    #[test]
    fn extract_reorder_and_duplicate() {
        let doc = make_pdf(&["one", "two", "three"]);
        let out = extract(&doc, &[3, 1, 3]).unwrap();
        assert_eq!(out.get_pages().len(), 3);
        assert_eq!(page_text(&out, 1), "three");
        assert_eq!(page_text(&out, 2), "one");
        assert_eq!(page_text(&out, 3), "three");
    }

    #[test]
    fn rotate_accumulates() {
        let mut doc = make_pdf(&["one"]);
        organize(&mut doc, &[PageOp { source: 1, rotate: 90 }]).unwrap();
        organize(&mut doc, &[PageOp { source: 1, rotate: 270 }]).unwrap();
        let id = doc.get_pages()[&1];
        assert_eq!(doc.get_dictionary(id).unwrap().get(b"Rotate").unwrap().as_i64().unwrap(), 0);
    }

    #[test]
    fn split_every_two() {
        let doc = make_pdf(&["a", "b", "c", "d", "e"]);
        let parts = split_every(&doc, 2).unwrap();
        assert_eq!(parts.iter().map(|d| d.get_pages().len()).collect::<Vec<_>>(), vec![2, 2, 1]);
    }

    #[test]
    fn rejects_missing_page() {
        let mut doc = make_pdf(&["a"]);
        assert!(organize(&mut doc, &[PageOp { source: 2, rotate: 0 }]).is_err());
    }
}
