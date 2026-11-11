//! Compare two documents page by page and word by word.
use serde::Serialize;
use similar::{Algorithm, ChangeTag, DiffOp as PageOp, TextDiff};

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    /// "equal" | "insert" | "delete"
    pub kind: &'static str,
    pub text: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PageDiff {
    pub page_a: Option<u32>,
    pub page_b: Option<u32>,
    /// "changed" | "added" | "removed"
    pub status: &'static str,
    pub segments: Vec<Segment>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DiffReport {
    pub pages_a: usize,
    pub pages_b: usize,
    pub pages_changed: usize,
    pub pages_added: usize,
    pub pages_removed: usize,
    pub words_inserted: usize,
    pub words_deleted: usize,
    pub identical: bool,
    pub pages: Vec<PageDiff>,
}

fn norm(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn words(s: &str) -> usize {
    s.split_whitespace().count()
}

fn word_segments(a: &str, b: &str) -> Vec<Segment> {
    let diff = TextDiff::configure().algorithm(Algorithm::Myers).diff_words(a, b);
    let mut out: Vec<Segment> = vec![];
    for c in diff.iter_all_changes() {
        let kind = match c.tag() {
            ChangeTag::Equal => "equal",
            ChangeTag::Insert => "insert",
            ChangeTag::Delete => "delete",
        };
        match out.last_mut() {
            Some(last) if last.kind == kind => last.text.push_str(c.value()),
            _ => out.push(Segment { kind, text: c.value().to_string() }),
        }
    }
    out
}

pub fn diff_pages(a: &[String], b: &[String]) -> DiffReport {
    let na: Vec<String> = a.iter().map(|s| norm(s)).collect();
    let nb: Vec<String> = b.iter().map(|s| norm(s)).collect();
    let mut rep = DiffReport { pages_a: a.len(), pages_b: b.len(), ..Default::default() };

    let push_pair = |rep: &mut DiffReport, i: usize, j: usize| {
        let segs = word_segments(&na[i], &nb[j]);
        for s in &segs {
            match s.kind {
                "insert" => rep.words_inserted += words(&s.text),
                "delete" => rep.words_deleted += words(&s.text),
                _ => {}
            }
        }
        rep.pages_changed += 1;
        rep.pages.push(PageDiff { page_a: Some(i as u32 + 1), page_b: Some(j as u32 + 1), status: "changed", segments: segs });
    };

    for op in similar::capture_diff_slices(Algorithm::Myers, &na, &nb) {
        match op {
            PageOp::Equal { .. } => {}
            PageOp::Delete { old_index, old_len, .. } => {
                for i in old_index..old_index + old_len {
                    rep.pages_removed += 1;
                    rep.words_deleted += words(&na[i]);
                    rep.pages.push(PageDiff { page_a: Some(i as u32 + 1), page_b: None, status: "removed", segments: vec![Segment { kind: "delete", text: na[i].clone() }] });
                }
            }
            PageOp::Insert { new_index, new_len, .. } => {
                for j in new_index..new_index + new_len {
                    rep.pages_added += 1;
                    rep.words_inserted += words(&nb[j]);
                    rep.pages.push(PageDiff { page_a: None, page_b: Some(j as u32 + 1), status: "added", segments: vec![Segment { kind: "insert", text: nb[j].clone() }] });
                }
            }
            PageOp::Replace { old_index, old_len, new_index, new_len } => {
                let pair = old_len.min(new_len);
                for k in 0..pair {
                    push_pair(&mut rep, old_index + k, new_index + k);
                }
                for i in old_index + pair..old_index + old_len {
                    rep.pages_removed += 1;
                    rep.words_deleted += words(&na[i]);
                    rep.pages.push(PageDiff { page_a: Some(i as u32 + 1), page_b: None, status: "removed", segments: vec![Segment { kind: "delete", text: na[i].clone() }] });
                }
                for j in new_index + pair..new_index + new_len {
                    rep.pages_added += 1;
                    rep.words_inserted += words(&nb[j]);
                    rep.pages.push(PageDiff { page_a: None, page_b: Some(j as u32 + 1), status: "added", segments: vec![Segment { kind: "insert", text: nb[j].clone() }] });
                }
            }
        }
    }
    rep.identical = rep.pages.is_empty();
    rep
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn identical_ignores_whitespace() {
        let r = diff_pages(&s(&["a  b\nc"]), &s(&["a b c"]));
        assert!(r.identical);
    }

    #[test]
    fn word_level_change_on_a_page() {
        let r = diff_pages(&s(&["pay 100 dollars by friday", "same"]), &s(&["pay 250 dollars by friday", "same"]));
        assert_eq!((r.pages_changed, r.words_inserted, r.words_deleted), (1, 1, 1));
        let kinds: Vec<_> = r.pages[0].segments.iter().map(|x| x.kind).collect();
        assert!(kinds.contains(&"insert") && kinds.contains(&"delete"));
    }

    #[test]
    fn inserted_page_does_not_shift_the_rest() {
        let r = diff_pages(&s(&["one", "three"]), &s(&["one", "two", "three"]));
        assert_eq!((r.pages_added, r.pages_changed, r.pages_removed), (1, 0, 0));
        assert_eq!(r.pages[0].page_b, Some(2));
    }
}
