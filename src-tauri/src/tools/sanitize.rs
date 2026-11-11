//! Remove hidden and identifying data from a PDF.
//!
//! Works on an in-memory `Document`; the caller writes the result to a NEW file.
//! Covers: metadata (Info, XMP, PieceInfo), comments and markup, attached files,
//! JavaScript and launch-type actions, filled-in form values and page thumbnails.
//! Hidden layers are detected and reported, but their content is not removed.
use super::pdfutil::resolve_obj;
use crate::error::AppResult;
use lopdf::{Dictionary, Document, Object, ObjectId};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

/// Every option defaults to on. Missing keys in the JSON mean "on".
#[derive(Deserialize, Clone, Copy, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct SanitizeOptions {
    pub metadata: bool,
    pub comments: bool,
    pub attachments: bool,
    pub javascript: bool,
    pub hidden_layers: bool,
    pub form_values: bool,
    pub thumbnails: bool,
}

impl Default for SanitizeOptions {
    fn default() -> Self {
        SanitizeOptions { metadata: true, comments: true, attachments: true, javascript: true, hidden_layers: true, form_values: true, thumbnails: true }
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct Removed {
    pub category: String,
    pub count: u32,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct SanitizeReport {
    pub removed: Vec<Removed>,
    pub warnings: Vec<String>,
    pub objects_before: usize,
    pub objects_after: usize,
}

fn note(rep: &mut SanitizeReport, category: &str, count: u32) {
    if count > 0 {
        rep.removed.push(Removed { category: category.to_string(), count });
    }
}

pub fn sanitize(doc: &mut Document, opts: &SanitizeOptions) -> AppResult<SanitizeReport> {
    let mut rep = SanitizeReport { objects_before: doc.objects.len(), ..Default::default() };
    let root = root_id(doc);
    let page_ids: Vec<ObjectId> = doc.get_pages().values().copied().collect();

    if opts.metadata {
        let n = strip_metadata(doc);
        note(&mut rep, "metadata items", n);
    }
    if opts.comments || opts.attachments {
        let (comments, files) = strip_annotations(doc, &page_ids, opts);
        note(&mut rep, "comments and markup", comments);
        note(&mut rep, "attached files", files);
    }
    if opts.attachments {
        let mut n = remove_name_tree(doc, root, b"EmbeddedFiles");
        n += remove_key_everywhere(doc, b"AF");
        note(&mut rep, "attached files", n);
    }
    if opts.javascript {
        let n = strip_scripts(doc, root);
        note(&mut rep, "scripts and actions", n);
    }
    if opts.hidden_layers {
        let n = hidden_layer_count(doc, root);
        if n > 0 {
            rep.warnings.push(format!(
                "Found {n} hidden layer{}. Their content is still in the file. To remove it for good, print the document to a new PDF.",
                if n == 1 { "" } else { "s" }
            ));
        }
    }
    if opts.form_values {
        let n = clear_form_values(doc, root);
        note(&mut rep, "form values", n);
    }
    if opts.thumbnails {
        let n = remove_key_everywhere(doc, b"Thumb");
        note(&mut rep, "page thumbnails", n);
    }

    // Anything we cut loose (info dictionary, XMP stream, attachments, scripts) goes now.
    doc.prune_objects();
    rep.objects_after = doc.objects.len();
    Ok(rep)
}

// ------------------------------------------------------------------ helpers

fn dict_of(o: &Object) -> Option<&Dictionary> {
    match o {
        Object::Dictionary(d) => Some(d),
        Object::Stream(s) => Some(&s.dict),
        _ => None,
    }
}

fn dict_of_mut(o: &mut Object) -> Option<&mut Dictionary> {
    match o {
        Object::Dictionary(d) => Some(d),
        Object::Stream(s) => Some(&mut s.dict),
        _ => None,
    }
}

fn dict(doc: &Document, id: ObjectId) -> Option<&Dictionary> {
    doc.objects.get(&id).and_then(dict_of)
}

fn dict_mut(doc: &mut Document, id: ObjectId) -> Option<&mut Dictionary> {
    doc.objects.get_mut(&id).and_then(dict_of_mut)
}

fn root_id(doc: &Document) -> Option<ObjectId> {
    match doc.trailer.get(b"Root") {
        Ok(Object::Reference(id)) => Some(*id),
        _ => None,
    }
}

fn name_of(o: &Object) -> Option<Vec<u8>> {
    match o {
        Object::Name(n) => Some(n.clone()),
        _ => None,
    }
}

/// Remove `key` from every dictionary (and stream dictionary) in the file. Returns how many had it.
fn remove_key_everywhere(doc: &mut Document, key: &[u8]) -> u32 {
    let mut n = 0;
    for obj in doc.objects.values_mut() {
        if let Some(d) = dict_of_mut(obj) {
            if d.remove(key).is_some() {
                n += 1;
            }
        }
    }
    n
}

/// Remove `key` (for example `EmbeddedFiles`, `JavaScript`) from the catalog's `/Names` dictionary.
fn remove_name_tree(doc: &mut Document, root: Option<ObjectId>, key: &[u8]) -> u32 {
    let Some(r) = root else { return 0 };
    let names = match dict(doc, r).and_then(|c| c.get(b"Names").ok()) {
        Some(o) => o.clone(),
        None => return 0,
    };
    let mut n = 0;
    match names {
        Object::Reference(id) => {
            if let Some(d) = dict_mut(doc, id) {
                if d.remove(key).is_some() {
                    n += 1;
                }
            }
        }
        Object::Dictionary(_) => {
            if let Some(Ok(Object::Dictionary(d))) = dict_mut(doc, r).map(|c| c.get_mut(b"Names")) {
                if d.remove(key).is_some() {
                    n += 1;
                }
            }
        }
        _ => {}
    }
    n
}

// ------------------------------------------------------------------ metadata

fn strip_metadata(doc: &mut Document) -> u32 {
    let mut n = 0;
    // Document information dictionary (author, title, dates, producer).
    let info = doc.trailer.get(b"Info").ok().cloned();
    if let Some(o) = info {
        doc.trailer.remove(b"Info");
        if let Object::Reference(id) = o {
            doc.objects.remove(&id);
        }
        n += 1;
    }
    // XMP packets and application-private data, wherever they hang.
    n += remove_key_everywhere(doc, b"Metadata");
    n += remove_key_everywhere(doc, b"PieceInfo");
    n
}

// ------------------------------------------------------------------ annotations

/// Returns (comments removed, attached-file annotations removed). Links and form widgets always stay.
fn strip_annotations(doc: &mut Document, page_ids: &[ObjectId], opts: &SanitizeOptions) -> (u32, u32) {
    let (mut comments, mut files) = (0u32, 0u32);
    for &pid in page_ids {
        let Some(annots) = dict(doc, pid).and_then(|d| d.get(b"Annots").ok()).cloned() else { continue };
        let (items, holder): (Vec<Object>, Option<ObjectId>) = match annots {
            Object::Array(a) => (a, None),
            Object::Reference(id) => match doc.objects.get(&id) {
                Some(Object::Array(a)) => (a.clone(), Some(id)),
                _ => continue,
            },
            _ => continue,
        };
        let mut kept: Vec<Object> = Vec::with_capacity(items.len());
        let mut dropped = false;
        for item in items {
            let subtype = dict_of(resolve_obj(doc, &item)).and_then(|d| d.get(b"Subtype").ok()).and_then(name_of);
            let keep = match subtype.as_deref() {
                None => true,
                Some(b"Link") | Some(b"Widget") => true,
                Some(b"FileAttachment") => {
                    if opts.attachments {
                        files += 1;
                        false
                    } else {
                        true
                    }
                }
                Some(_) => {
                    if opts.comments {
                        comments += 1;
                        false
                    } else {
                        true
                    }
                }
            };
            if keep {
                kept.push(item);
            } else {
                dropped = true;
            }
        }
        if dropped {
            match holder {
                Some(id) => {
                    doc.objects.insert(id, Object::Array(kept));
                }
                None => {
                    if let Some(d) = dict_mut(doc, pid) {
                        d.set("Annots", Object::Array(kept));
                    }
                }
            }
        }
    }
    (comments, files)
}

// ------------------------------------------------------------------ scripts and actions

fn is_risky_action(doc: &Document, value: &Object) -> bool {
    match dict_of(resolve_obj(doc, value)).and_then(|d| d.get(b"S").ok()).and_then(name_of) {
        Some(s) => matches!(s.as_slice(), b"JavaScript" | b"Launch" | b"ImportData" | b"SubmitForm"),
        None => false,
    }
}

fn strip_scripts(doc: &mut Document, root: Option<ObjectId>) -> u32 {
    let mut n = remove_name_tree(doc, root, b"JavaScript");
    // Additional-actions dictionaries (page open/close, field calculate/validate, ...).
    n += remove_key_everywhere(doc, b"AA");
    // A single action (link, button, outline item) or the open action, when it runs code or a program.
    let mut targets: Vec<(ObjectId, &'static [u8])> = Vec::new();
    for (id, obj) in doc.objects.iter() {
        if let Some(d) = dict_of(obj) {
            for key in [&b"A"[..], &b"OpenAction"[..]] {
                if let Ok(v) = d.get(key) {
                    if is_risky_action(doc, v) {
                        targets.push((*id, key));
                    }
                }
            }
        }
    }
    for (id, key) in targets {
        if let Some(d) = dict_mut(doc, id) {
            if d.remove(key).is_some() {
                n += 1;
            }
        }
    }
    n
}

// ------------------------------------------------------------------ hidden layers

fn hidden_layer_count(doc: &Document, root: Option<ObjectId>) -> usize {
    let Some(r) = root else { return 0 };
    let Some(cat) = dict(doc, r) else { return 0 };
    let Some(ocp) = cat.get(b"OCProperties").ok().and_then(|o| dict_of(resolve_obj(doc, o))) else { return 0 };
    let Some(d) = ocp.get(b"D").ok().and_then(|o| dict_of(resolve_obj(doc, o))) else { return 0 };
    match d.get(b"OFF").ok().map(|o| resolve_obj(doc, o)) {
        Some(Object::Array(a)) => a.len(),
        _ => 0,
    }
}

// ------------------------------------------------------------------ form values

fn acroform_mut(doc: &mut Document, root: ObjectId) -> Option<&mut Dictionary> {
    let target = dict(doc, root)?.get(b"AcroForm").ok()?.clone();
    match target {
        Object::Reference(id) => dict_mut(doc, id),
        Object::Dictionary(_) => dict_mut(doc, root)?.get_mut(b"AcroForm").ok()?.as_dict_mut().ok(),
        _ => None,
    }
}

/// Clears the value of every form field and its widgets' appearances. Returns how many fields had a value.
fn clear_form_values(doc: &mut Document, root: Option<ObjectId>) -> u32 {
    let Some(r) = root else { return 0 };
    let mut stack: Vec<(ObjectId, bool)> = Vec::new();
    {
        let Some(cat) = dict(doc, r) else { return 0 };
        let Some(acro) = cat.get(b"AcroForm").ok().and_then(|o| dict_of(resolve_obj(doc, o))) else { return 0 };
        if let Some(Object::Array(fields)) = acro.get(b"Fields").ok().map(|o| resolve_obj(doc, o)) {
            for f in fields {
                if let Object::Reference(id) = f {
                    stack.push((*id, false));
                }
            }
        }
    }

    let mut visited: HashSet<ObjectId> = HashSet::new();
    let mut n = 0;
    while let Some((id, parent_cleared)) = stack.pop() {
        if !visited.insert(id) {
            continue;
        }
        let (has_value, kids, text_appearance, has_appearance, has_state) = {
            let Some(d) = dict(doc, id) else { continue };
            let mut kids: Vec<ObjectId> = Vec::new();
            if let Ok(k) = d.get(b"Kids") {
                if let Object::Array(a) = resolve_obj(doc, k) {
                    for it in a {
                        if let Object::Reference(kid) = it {
                            kids.push(*kid);
                        }
                    }
                }
            }
            let ap = d.get(b"AP").ok().and_then(|o| dict_of(resolve_obj(doc, o)));
            let normal = ap.and_then(|a| a.get(b"N").ok()).map(|o| resolve_obj(doc, o));
            let text_appearance = matches!(normal, Some(Object::Stream(_)));
            (d.has(b"V"), kids, text_appearance, ap.is_some(), d.has(b"AS"))
        };
        let cleared = parent_cleared || has_value;
        if cleared {
            if let Some(d) = dict_mut(doc, id) {
                if d.remove(b"V").is_some() {
                    n += 1;
                }
                if has_appearance && text_appearance {
                    d.remove(b"AP");
                } else if has_state {
                    // Check boxes and radio buttons: switch back to their "off" appearance.
                    d.set("AS", Object::Name(b"Off".to_vec()));
                }
            }
        }
        for kid in kids {
            stack.push((kid, cleared));
        }
    }
    if n > 0 {
        if let Some(a) = acroform_mut(doc, r) {
            a.set("NeedAppearances", Object::Boolean(true));
        }
    }
    n
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::testutil::make_pdf;
    use lopdf::dictionary;

    fn first_page(doc: &Document) -> ObjectId {
        *doc.get_pages().values().next().unwrap()
    }

    #[test]
    fn metadata_info_dictionary_is_removed() {
        let mut d = make_pdf(&["hello"]);
        let info = d.add_object(dictionary! { "Author" => Object::string_literal("Someone") });
        d.trailer.set("Info", info);
        let rep = sanitize(&mut d, &SanitizeOptions::default()).unwrap();
        assert!(d.trailer.get(b"Info").is_err());
        assert!(rep.removed.iter().any(|r| r.category == "metadata items"));
        assert!(rep.objects_after <= rep.objects_before);
    }

    #[test]
    fn comments_go_but_links_stay() {
        let mut d = make_pdf(&["hello"]);
        let note = d.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Text", "Contents" => Object::string_literal("secret") });
        let link = d.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Link" });
        let page = first_page(&d);
        d.get_dictionary_mut(page).unwrap().set("Annots", vec![Object::Reference(note), Object::Reference(link)]);
        let rep = sanitize(&mut d, &SanitizeOptions::default()).unwrap();
        let annots = d.get_dictionary(page).unwrap().get(b"Annots").unwrap().as_array().unwrap().len();
        assert_eq!(annots, 1);
        assert_eq!(rep.removed.iter().find(|r| r.category == "comments and markup").map(|r| r.count), Some(1));
    }

    #[test]
    fn options_can_keep_data() {
        let mut d = make_pdf(&["hello"]);
        let info = d.add_object(dictionary! { "Author" => Object::string_literal("Someone") });
        d.trailer.set("Info", info);
        let opts = SanitizeOptions { metadata: false, ..Default::default() };
        sanitize(&mut d, &opts).unwrap();
        assert!(d.trailer.get(b"Info").is_ok());
    }

    #[test]
    fn missing_options_default_to_on() {
        let o: SanitizeOptions = serde_json::from_value(serde_json::json!({ "metadata": false })).unwrap();
        assert!(!o.metadata && o.comments && o.thumbnails && o.hidden_layers);
    }
}
