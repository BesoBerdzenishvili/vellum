//! Per-document retrieval index. BM25 always works with zero models; if an embedding model is
//! active, vectors are added and the two rankings are fused with reciprocal rank fusion.
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub mod store;

const CHUNK_CHARS: usize = 1000;
const OVERLAP_CHARS: usize = 150;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Chunk {
    pub page: u32,
    pub text: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub page: u32,
    pub text: String,
    pub score: f32,
    /// Which file the passage is from. Only set when several files are searched together.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Default)]
pub struct DocIndex {
    pub chunks: Vec<Chunk>,
    tf: Vec<HashMap<String, u32>>,
    df: HashMap<String, u32>,
    len: Vec<usize>,
    avg_len: f32,
    pub vectors: Option<Vec<Vec<f32>>>,
    /// Id of the embedding model that made `vectors`. Saved with the index so vectors are only reused by the same model.
    pub model: Option<String>,
}

pub fn tokenize(s: &str) -> Vec<String> {
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| t.chars().count() >= 2)
        .map(|t| t.to_string())
        .collect()
}

/// Split page text into overlapping windows that break on whitespace.
pub fn chunk_pages(pages: &[(u32, String)]) -> Vec<Chunk> {
    let mut out = vec![];
    for (page, text) in pages {
        let chars: Vec<char> = text.split_whitespace().collect::<Vec<_>>().join(" ").chars().collect();
        if chars.is_empty() {
            continue;
        }
        let mut start = 0;
        while start < chars.len() {
            let mut end = (start + CHUNK_CHARS).min(chars.len());
            if end < chars.len() {
                if let Some(back) = chars[start..end].iter().rposition(|c| *c == ' ') {
                    if back > CHUNK_CHARS / 2 {
                        end = start + back;
                    }
                }
            }
            let piece: String = chars[start..end].iter().collect();
            if piece.trim().chars().count() > 0 {
                out.push(Chunk { page: *page, text: piece.trim().to_string() });
            }
            if end >= chars.len() {
                break;
            }
            start = end.saturating_sub(OVERLAP_CHARS).max(start + 1);
        }
    }
    out
}

impl DocIndex {
    pub fn build(pages: &[(u32, String)]) -> DocIndex {
        Self::from_chunks(chunk_pages(pages))
    }

    /// Rebuild the word statistics from chunks. Used by `build` and when an index is read back from the cache,
    /// so only the chunks (and vectors) need to be stored.
    pub fn from_chunks(chunks: Vec<Chunk>) -> DocIndex {
        let mut tf = Vec::with_capacity(chunks.len());
        let mut df: HashMap<String, u32> = HashMap::new();
        let mut len = Vec::with_capacity(chunks.len());
        for c in &chunks {
            let toks = tokenize(&c.text);
            len.push(toks.len());
            let mut m: HashMap<String, u32> = HashMap::new();
            for t in toks {
                *m.entry(t).or_insert(0) += 1;
            }
            for k in m.keys() {
                *df.entry(k.clone()).or_insert(0) += 1;
            }
            tf.push(m);
        }
        let avg_len = if len.is_empty() { 0.0 } else { len.iter().sum::<usize>() as f32 / len.len() as f32 };
        DocIndex { chunks, tf, df, len, avg_len, vectors: None, model: None }
    }

    fn bm25(&self, query: &str) -> Vec<(usize, f32)> {
        let (k1, b) = (1.5f32, 0.75f32);
        let n = self.chunks.len() as f32;
        let q = tokenize(query);
        let mut scores: Vec<(usize, f32)> = (0..self.chunks.len())
            .map(|i| {
                let mut s = 0.0;
                for t in &q {
                    let f = *self.tf[i].get(t).unwrap_or(&0) as f32;
                    if f == 0.0 {
                        continue;
                    }
                    let df = *self.df.get(t).unwrap_or(&0) as f32;
                    let idf = ((n - df + 0.5) / (df + 0.5) + 1.0).ln();
                    let norm = 1.0 - b + b * (self.len[i] as f32 / self.avg_len.max(1.0));
                    s += idf * (f * (k1 + 1.0)) / (f + k1 * norm);
                }
                (i, s)
            })
            .filter(|(_, s)| *s > 0.0)
            .collect();
        scores.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        scores
    }

    fn dense(&self, qvec: &[f32]) -> Vec<(usize, f32)> {
        let Some(vs) = &self.vectors else { return vec![] };
        let mut scores: Vec<(usize, f32)> = vs.iter().enumerate().map(|(i, v)| (i, cosine(qvec, v))).collect();
        scores.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        scores
    }

    /// Top-k chunks. `qvec` is the embedded query when an embedding model is active.
    pub fn retrieve(&self, query: &str, qvec: Option<&[f32]>, k: usize) -> Vec<Hit> {
        let lexical = self.bm25(query);
        let semantic = qvec.map(|v| self.dense(v)).unwrap_or_default();
        let mut fused: HashMap<usize, f32> = HashMap::new();
        for (rank, (i, _)) in lexical.iter().take(40).enumerate() {
            *fused.entry(*i).or_insert(0.0) += 1.0 / (60.0 + rank as f32);
        }
        for (rank, (i, _)) in semantic.iter().take(40).enumerate() {
            *fused.entry(*i).or_insert(0.0) += 1.0 / (60.0 + rank as f32);
        }
        let mut ranked: Vec<(usize, f32)> = fused.into_iter().collect();
        ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        ranked
            .into_iter()
            .take(k)
            .map(|(i, s)| Hit { page: self.chunks[i].page, text: self.chunks[i].text.clone(), score: s, source: None })
            .collect()
    }
}

/// Search several indexes as if they were one: word statistics are shared, so a passage from a small
/// file is not drowned out by a big one. `parts` are (label, index). Page 0 means the file has no pages.
pub fn retrieve_multi(parts: &[(&str, &DocIndex)], query: &str, qvec: Option<&[f32]>, k: usize) -> Vec<Hit> {
    let n_chunks: usize = parts.iter().map(|(_, ix)| ix.chunks.len()).sum();
    if n_chunks == 0 {
        return vec![];
    }
    let n = n_chunks as f32;
    let total_len: usize = parts.iter().map(|(_, ix)| ix.len.iter().sum::<usize>()).sum();
    let avg_len = (total_len as f32 / n).max(1.0);
    let q = tokenize(query);
    let mut df: HashMap<&str, u32> = HashMap::new();
    for t in &q {
        let c: u32 = parts.iter().map(|(_, ix)| *ix.df.get(t).unwrap_or(&0)).sum();
        df.insert(t.as_str(), c);
    }
    let (k1, bb) = (1.5f32, 0.75f32);
    let mut lexical: Vec<(usize, usize, f32)> = vec![];
    for (pi, (_, ix)) in parts.iter().enumerate() {
        for ci in 0..ix.chunks.len() {
            let mut s = 0.0f32;
            for t in &q {
                let f = *ix.tf[ci].get(t).unwrap_or(&0) as f32;
                if f == 0.0 {
                    continue;
                }
                let d = *df.get(t.as_str()).unwrap_or(&0) as f32;
                let idf = ((n - d + 0.5) / (d + 0.5) + 1.0).ln();
                let norm = 1.0 - bb + bb * (ix.len[ci] as f32 / avg_len);
                s += idf * (f * (k1 + 1.0)) / (f + k1 * norm);
            }
            if s > 0.0 {
                lexical.push((pi, ci, s));
            }
        }
    }
    lexical.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));

    // Meaning-based ranking only when every non-empty file was embedded by the same model as the query.
    let mut semantic: Vec<(usize, usize, f32)> = vec![];
    if let Some(qv) = qvec {
        let same_model = parts.iter().all(|(_, ix)| {
            ix.chunks.is_empty() || ix.vectors.as_ref().map_or(false, |vs| vs.first().map_or(false, |v| v.len() == qv.len()))
        });
        if same_model {
            for (pi, (_, ix)) in parts.iter().enumerate() {
                if let Some(vs) = &ix.vectors {
                    for (ci, v) in vs.iter().enumerate() {
                        semantic.push((pi, ci, cosine(qv, v)));
                    }
                }
            }
            semantic.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));
        }
    }

    let mut fused: HashMap<(usize, usize), f32> = HashMap::new();
    for (rank, (pi, ci, _)) in lexical.iter().take(40).enumerate() {
        *fused.entry((*pi, *ci)).or_insert(0.0) += 1.0 / (60.0 + rank as f32);
    }
    for (rank, (pi, ci, _)) in semantic.iter().take(40).enumerate() {
        *fused.entry((*pi, *ci)).or_insert(0.0) += 1.0 / (60.0 + rank as f32);
    }
    let mut ranked: Vec<((usize, usize), f32)> = fused.into_iter().collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
    ranked
        .into_iter()
        .take(k)
        .map(|((pi, ci), s)| {
            let (label, ix) = &parts[pi];
            Hit { page: ix.chunks[ci].page, text: ix.chunks[ci].text.clone(), score: s, source: Some(label.to_string()) }
        })
        .collect()
}

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    let (mut dot, mut na, mut nb) = (0.0f32, 0.0f32, 0.0f32);
    for (x, y) in a.iter().zip(b.iter()) {
        dot += x * y;
        na += x * x;
        nb += y * y;
    }
    if na == 0.0 || nb == 0.0 {
        0.0
    } else {
        dot / (na.sqrt() * nb.sqrt())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bm25_finds_the_right_page() {
        let idx = DocIndex::build(&[
            (1, "The quarterly revenue grew by twelve percent in Europe.".into()),
            (2, "Employees must badge in at the front desk every morning.".into()),
            (3, "მადლობა ყველას მონაწილეობისთვის და თბილისის ოფისისთვის.".into()),
        ]);
        assert_eq!(idx.retrieve("revenue growth Europe", None, 1)[0].page, 1);
        assert_eq!(idx.retrieve("badge front desk", None, 1)[0].page, 2);
        assert_eq!(idx.retrieve("თბილისის", None, 1)[0].page, 3);
    }

    #[test]
    fn long_pages_are_chunked_with_overlap() {
        let text = "word ".repeat(1000);
        let chunks = chunk_pages(&[(1, text)]);
        assert!(chunks.len() > 3);
        assert!(chunks.iter().all(|c| c.page == 1));
    }

    #[test]
    fn searching_several_files_names_the_source() {
        let a = DocIndex::build(&[(1, "The lease runs for twelve months and renews automatically.".into()), (2, "Rent is due on the first of each month.".into())]);
        let b = DocIndex::build(&[(0, "Meeting notes: we agreed to move the launch to March and hire two engineers.".into())]);
        let parts = [("lease.pdf", &a), ("notes.txt", &b)];
        let hits = retrieve_multi(&parts, "when is rent due", None, 2);
        assert_eq!(hits[0].source.as_deref(), Some("lease.pdf"));
        assert_eq!(hits[0].page, 2);
        let hits = retrieve_multi(&parts, "launch March engineers", None, 1);
        assert_eq!(hits[0].source.as_deref(), Some("notes.txt"));
        assert_eq!(hits[0].page, 0, "page 0 means the file has no pages");
        assert!(retrieve_multi(&[], "x", None, 3).is_empty());
        assert!(retrieve_multi(&parts, "zzzz", None, 3).is_empty());
    }
}
