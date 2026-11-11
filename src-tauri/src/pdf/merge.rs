//! Merge several documents into one. Pages keep their content, fonts and annotations.
//! Outlines (bookmarks) and AcroForm of the inputs are not carried over yet.
use super::materialize_inherited;
use crate::error::{AppError, AppResult};
use lopdf::{dictionary, Document, Object, ObjectId};
use std::collections::BTreeMap;

pub fn merge(docs: Vec<Document>) -> AppResult<Document> {
    if docs.len() < 2 {
        return Err(AppError::msg("Pick at least two documents to merge."));
    }
    concat(docs)
}

/// Concatenate one or more documents (internal callers such as OCR may pass a single document).
pub fn concat(mut docs: Vec<Document>) -> AppResult<Document> {
    let mut out = Document::with_version("1.7");
    let mut next_id = 1u32;
    let mut page_ids: Vec<ObjectId> = vec![];
    let mut objects: BTreeMap<ObjectId, Object> = BTreeMap::new();

    for doc in docs.iter_mut() {
        materialize_inherited(doc)?;
        doc.renumber_objects_with(next_id);
        next_id = doc.max_id + 1;
        page_ids.extend(doc.page_iter());
        for (id, obj) in std::mem::take(&mut doc.objects) {
            // Structural nodes are rebuilt below; everything else (pages, fonts, images, annots) is kept.
            let skip = matches!(obj.type_name().unwrap_or(""), "Catalog" | "Pages" | "Outlines");
            if !skip {
                objects.insert(id, obj);
            }
        }
    }

    let pages_id = (next_id, 0);
    let catalog_id = (next_id + 1, 0);
    for pid in &page_ids {
        if let Some(Object::Dictionary(d)) = objects.get_mut(pid) {
            d.set("Parent", pages_id);
        }
    }
    out.objects = objects;
    out.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Count" => page_ids.len() as i64,
            "Kids" => page_ids.iter().map(|id| Object::Reference(*id)).collect::<Vec<_>>(),
        }),
    );
    out.objects.insert(catalog_id, Object::Dictionary(dictionary! { "Type" => "Catalog", "Pages" => pages_id }));
    out.trailer.set("Root", catalog_id);
    out.max_id = next_id + 1;
    out.prune_objects();
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::testutil::make_pdf;

    #[test]
    fn merges_in_order_and_survives_save_load() {
        let merged = merge(vec![make_pdf(&["a1", "a2"]), make_pdf(&["b1"])]).unwrap();
        let mut merged = merged;
        let mut buf = vec![];
        merged.save_to(&mut buf).unwrap();
        let reloaded = Document::load_mem(&buf).unwrap();
        assert_eq!(reloaded.get_pages().len(), 3);
        let texts: Vec<String> = (1..=3).map(|n| reloaded.extract_text(&[n]).unwrap().trim().to_string()).collect();
        assert_eq!(texts, vec!["a1", "a2", "b1"]);
    }

    #[test]
    fn needs_two() {
        assert!(merge(vec![make_pdf(&["x"])]).is_err());
    }
}
