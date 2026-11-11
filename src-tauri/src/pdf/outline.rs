//! Writes the bookmark tree (`/Outlines`) into a document.
//!
//! `page` is a 1-based page of the document being written (after any page reordering), so callers map
//! their entries onto the final page list first. An entry without a page, or with a page that does not
//! exist, is written without a destination. An empty list removes the outline.
use super::text_string;
use crate::error::AppResult;
use lopdf::{dictionary, Dictionary, Document, Object, ObjectId};
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OutlineItem {
    pub title: String,
    pub page: Option<u32>,
    #[serde(default)]
    pub children: Vec<OutlineItem>,
}

/// Replace the document's outline. Returns how many entries were written.
pub fn write_outline(doc: &mut Document, items: &[OutlineItem]) -> AppResult<usize> {
    if items.is_empty() {
        doc.catalog_mut()?.remove(b"Outlines");
        doc.prune_objects();
        return Ok(0);
    }
    let pages = doc.get_pages();
    let root = doc.new_object_id();
    let (first, last, total) = write_level(doc, &pages, items, root);
    let (first, last) = (first.expect("non-empty"), last.expect("non-empty"));
    doc.objects.insert(
        root,
        Object::Dictionary(dictionary! {
            "Type" => "Outlines", "First" => first, "Last" => last, "Count" => total as i64,
        }),
    );
    doc.catalog_mut()?.set("Outlines", Object::Reference(root));
    doc.prune_objects(); // the old outline's objects are no longer referenced
    Ok(total)
}

/// Writes one level of siblings under `parent`. Returns (first, last, number of entries in this level and below).
fn write_level(doc: &mut Document, pages: &BTreeMap<u32, ObjectId>, items: &[OutlineItem], parent: ObjectId) -> (Option<ObjectId>, Option<ObjectId>, usize) {
    let ids: Vec<ObjectId> = items.iter().map(|_| doc.new_object_id()).collect();
    let mut total = 0;
    for (i, item) in items.iter().enumerate() {
        let mut d: Dictionary = dictionary! { "Title" => text_string(&item.title), "Parent" => parent };
        if i > 0 {
            d.set("Prev", ids[i - 1]);
        }
        if i + 1 < ids.len() {
            d.set("Next", ids[i + 1]);
        }
        if let Some(page_id) = item.page.and_then(|p| pages.get(&p)) {
            d.set("Dest", vec![Object::Reference(*page_id), Object::Name(b"Fit".to_vec())]);
        }
        let (first, last, below) = write_level(doc, pages, &item.children, ids[i]);
        if let (Some(f), Some(l)) = (first, last) {
            d.set("First", f);
            d.set("Last", l);
            d.set("Count", below as i64); // positive: shown open
        }
        total += 1 + below;
        doc.objects.insert(ids[i], Object::Dictionary(d));
    }
    (ids.first().copied(), ids.last().copied(), total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::testutil::make_pdf;

    fn item(title: &str, page: Option<u32>, children: Vec<OutlineItem>) -> OutlineItem {
        OutlineItem { title: title.into(), page, children }
    }
    fn title_of(doc: &Document, id: ObjectId) -> String {
        match doc.get_dictionary(id).unwrap().get(b"Title").unwrap() {
            // PDF text strings: UTF-16BE after a BOM, otherwise plain ASCII.
            Object::String(b, _) if b.starts_with(&[0xFE, 0xFF]) => {
                String::from_utf16(&b[2..].chunks(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect::<Vec<_>>()).unwrap()
            }
            Object::String(b, _) => String::from_utf8_lossy(b).to_string(),
            _ => panic!("no title"),
        }
    }

    #[test]
    fn writes_a_nested_outline_that_survives_a_save() {
        let mut doc = make_pdf(&["a", "b", "c"]);
        let items = vec![
            item("Chapter 1", Some(1), vec![item("1.1", Some(2), vec![]), item("1.2", Some(2), vec![])]),
            item("გამარჯობა", Some(3), vec![]),
            item("Nowhere", None, vec![]),
        ];
        assert_eq!(write_outline(&mut doc, &items).unwrap(), 5);

        let mut buf = vec![];
        doc.save_to(&mut buf).unwrap();
        let re = Document::load_mem(&buf).unwrap();
        let root = re.catalog().unwrap().get(b"Outlines").unwrap().as_reference().unwrap();
        let root_d = re.get_dictionary(root).unwrap();
        assert_eq!(root_d.get(b"Count").unwrap().as_i64().unwrap(), 5);

        let first = root_d.get(b"First").unwrap().as_reference().unwrap();
        assert_eq!(title_of(&re, first), "Chapter 1");
        let first_d = re.get_dictionary(first).unwrap();
        assert_eq!(first_d.get(b"Count").unwrap().as_i64().unwrap(), 2);
        let pages = re.get_pages();
        let dest = first_d.get(b"Dest").unwrap().as_array().unwrap();
        assert_eq!(dest[0].as_reference().unwrap(), pages[&1]);

        let child = first_d.get(b"First").unwrap().as_reference().unwrap();
        assert_eq!(title_of(&re, child), "1.1");
        assert_eq!(re.get_dictionary(child).unwrap().get(b"Dest").unwrap().as_array().unwrap()[0].as_reference().unwrap(), pages[&2]);
        let child2 = re.get_dictionary(child).unwrap().get(b"Next").unwrap().as_reference().unwrap();
        assert_eq!(title_of(&re, child2), "1.2");
        assert_eq!(re.get_dictionary(child2).unwrap().get(b"Parent").unwrap().as_reference().unwrap(), first);

        let second = first_d.get(b"Next").unwrap().as_reference().unwrap();
        assert_eq!(title_of(&re, second), "გამარჯობა");
        let third = re.get_dictionary(second).unwrap().get(b"Next").unwrap().as_reference().unwrap();
        assert!(re.get_dictionary(third).unwrap().get(b"Dest").is_err(), "no page, no destination");
        assert_eq!(root_d.get(b"Last").unwrap().as_reference().unwrap(), third);
    }

    #[test]
    fn replaces_an_old_outline_and_an_empty_list_removes_it() {
        let mut doc = make_pdf(&["a", "b"]);
        write_outline(&mut doc, &[item("Old", Some(1), vec![])]).unwrap();
        write_outline(&mut doc, &[item("New", Some(2), vec![])]).unwrap();
        let root = doc.catalog().unwrap().get(b"Outlines").unwrap().as_reference().unwrap();
        let first = doc.get_dictionary(root).unwrap().get(b"First").unwrap().as_reference().unwrap();
        assert_eq!(title_of(&doc, first), "New");
        let titles = doc.objects.values().filter(|o| matches!(o, Object::Dictionary(d) if d.has(b"Title"))).count();
        assert_eq!(titles, 1, "the old entries are gone");

        assert_eq!(write_outline(&mut doc, &[]).unwrap(), 0);
        assert!(doc.catalog().unwrap().get(b"Outlines").is_err());
    }
}
