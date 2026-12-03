//! On-disk copy of retrieval indexes, kept in Tauri's cache directory (`app_cache_dir()/index`).
//!
//! It is a cache, not a store of record: every file can be rebuilt from the document, so anything here may be
//! deleted at any time. Two rules keep it small:
//! - an index not used for `MAX_AGE_DAYS` days is removed, and
//! - when the folder is over `MAX_BYTES`, the least recently used indexes are removed until it fits.
//!
//! "Used" means the file's modified time: it is set when an index is saved and again each time one is loaded.
//!
//! File format (`<key>.vidx`): the 6 bytes `VIDX1\n`, a little-endian `u64` header length, the JSON header
//! (model id, vector size, chunks), then the vectors as raw little-endian `f32`, chunk by chunk.
//! Word statistics are not stored; `DocIndex::from_chunks` rebuilds them in a moment.
use super::{Chunk, DocIndex};
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// An index not used for this long is deleted.
pub const MAX_AGE_DAYS: u64 = 30;
/// Upper limit for the whole folder (1.5 GB). Least recently used indexes go first.
pub const MAX_BYTES: u64 = 1536 * 1024 * 1024;

const MAGIC: &[u8] = b"VIDX1\n";
const EXT: &str = "vidx";

#[derive(Serialize, Deserialize)]
struct Header {
    model: Option<String>,
    /// Length of each vector; 0 when the file has no vectors.
    dims: usize,
    chunks: Vec<Chunk>,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IndexCacheStats {
    pub total_bytes: u64,
    pub documents: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PruneReport {
    pub removed: u64,
    pub freed_bytes: u64,
}

fn path_for(dir: &Path, key: &str) -> AppResult<PathBuf> {
    // `key` is a content hash made by the caller; keep it filesystem-safe regardless.
    let safe: String = key.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    if safe.is_empty() {
        return Err(AppError::msg("Empty document key."));
    }
    Ok(dir.join(format!("{safe}.{EXT}")))
}

/// Write an index to the cache (atomically: a temp file, then a rename).
pub fn save(dir: &Path, key: &str, ix: &DocIndex) -> AppResult<()> {
    let final_path = path_for(dir, key)?;
    std::fs::create_dir_all(dir)?;
    // Only keep vectors that line up with the chunks; a half-built set is worse than none.
    let dims = ix
        .vectors
        .as_ref()
        .filter(|vs| vs.len() == ix.chunks.len() && !vs.is_empty())
        .and_then(|vs| vs.first().map(|v| v.len()))
        .filter(|d| *d > 0 && ix.vectors.as_ref().map_or(false, |vs| vs.iter().all(|v| v.len() == *d)))
        .unwrap_or(0);
    let header = Header { model: if dims > 0 { ix.model.clone() } else { None }, dims, chunks: ix.chunks.clone() };
    let head = serde_json::to_vec(&header)?;
    let mut buf = Vec::with_capacity(MAGIC.len() + 8 + head.len() + dims * ix.chunks.len() * 4);
    buf.extend_from_slice(MAGIC);
    buf.extend_from_slice(&(head.len() as u64).to_le_bytes());
    buf.extend_from_slice(&head);
    if dims > 0 {
        for v in ix.vectors.iter().flatten() {
            for x in v {
                buf.extend_from_slice(&x.to_le_bytes());
            }
        }
    }
    let tmp = final_path.with_extension("tmp");
    std::fs::write(&tmp, &buf)?;
    std::fs::rename(&tmp, &final_path)?;
    Ok(())
}

/// Read an index back. `active_model` is the embedding model in use now:
/// - `Some(id)`: the saved vectors must come from that same model; otherwise this returns `None`, so the caller
///   builds the index again (and embeds it again).
/// - `None`: the vectors are dropped and the index answers with keyword search only.
///
/// A missing, damaged or unreadable file is also `None`. A successful load counts as a use (see the module notes).
pub fn load(dir: &Path, key: &str, active_model: Option<&str>) -> Option<DocIndex> {
    let path = path_for(dir, key).ok()?;
    let data = std::fs::read(&path).ok()?;
    let rest = data.strip_prefix(MAGIC)?;
    let (len_bytes, rest) = rest.split_at_checked(8)?;
    let head_len = usize::try_from(u64::from_le_bytes(len_bytes.try_into().ok()?)).ok()?;
    let (head, body) = rest.split_at_checked(head_len)?;
    let header: Header = serde_json::from_slice(head).ok()?;

    let vectors = if header.dims > 0 {
        if body.len() != header.chunks.len().checked_mul(header.dims)?.checked_mul(4)? {
            return None;
        }
        Some(
            body.chunks_exact(header.dims * 4)
                .map(|row| row.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect::<Vec<f32>>())
                .collect::<Vec<_>>(),
        )
    } else if body.is_empty() {
        None
    } else {
        return None;
    };

    let (vectors, model) = match active_model {
        Some(m) => {
            if vectors.is_none() || header.model.as_deref() != Some(m) {
                return None;
            }
            (vectors, header.model)
        }
        None => (None, None),
    };
    let mut ix = DocIndex::from_chunks(header.chunks);
    ix.vectors = vectors;
    ix.model = model;
    touch(dir, key);
    Some(ix)
}

/// Mark an index as just used, so it is the last to be removed.
pub fn touch(dir: &Path, key: &str) {
    if let Ok(path) = path_for(dir, key) {
        if let Ok(f) = std::fs::OpenOptions::new().write(true).open(path) {
            let _ = f.set_modified(SystemTime::now());
        }
    }
}

struct Entry {
    path: PathBuf,
    used: SystemTime,
    bytes: u64,
}

fn entries(dir: &Path) -> Vec<Entry> {
    let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
    rd.filter_map(|e| e.ok())
        .filter(|e| e.path().extension().map_or(false, |x| x == EXT))
        .filter_map(|e| {
            let m = e.metadata().ok()?;
            m.is_file().then(|| Entry { path: e.path(), used: m.modified().unwrap_or(SystemTime::UNIX_EPOCH), bytes: m.len() })
        })
        .collect()
}

pub fn stats(dir: &Path) -> IndexCacheStats {
    let es = entries(dir);
    IndexCacheStats { total_bytes: es.iter().map(|e| e.bytes).sum(), documents: es.len() as u64 }
}

/// Apply the two rules: drop indexes unused for `max_age`, then, if the folder is still over `max_bytes`,
/// drop the least recently used ones until it fits. Also sweeps temp files left by an interrupted save.
pub fn prune(dir: &Path, now: SystemTime, max_age: Duration, max_bytes: u64) -> PruneReport {
    let mut report = PruneReport::default();
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.filter_map(|e| e.ok()).filter(|e| e.path().extension().map_or(false, |x| x == "tmp")) {
            let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| now.duration_since(t).ok()).map_or(false, |d| d > Duration::from_secs(3600));
            if old {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    let remove = |e: &Entry, report: &mut PruneReport| {
        if std::fs::remove_file(&e.path).is_ok() {
            report.removed += 1;
            report.freed_bytes += e.bytes;
            true
        } else {
            false
        }
    };
    let mut keep: Vec<Entry> = vec![];
    for e in entries(dir) {
        let idle = now.duration_since(e.used).unwrap_or_default();
        if idle > max_age {
            remove(&e, &mut report);
        } else {
            keep.push(e);
        }
    }
    keep.sort_by_key(|e| e.used); // least recently used first
    let mut total: u64 = keep.iter().map(|e| e.bytes).sum();
    for e in &keep {
        if total <= max_bytes {
            break;
        }
        if remove(e, &mut report) {
            total -= e.bytes;
        }
    }
    report
}

/// `prune` with the app's limits and the current time.
pub fn prune_default(dir: &Path) -> PruneReport {
    prune(dir, SystemTime::now(), Duration::from_secs(MAX_AGE_DAYS * 24 * 3600), MAX_BYTES)
}

/// Delete every saved index. Returns the bytes freed.
pub fn clear(dir: &Path) -> u64 {
    let mut freed = 0;
    for e in entries(dir) {
        if std::fs::remove_file(&e.path).is_ok() {
            freed += e.bytes;
        }
    }
    freed
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        std::env::temp_dir().join(format!("vellum-index-test-{}", uuid::Uuid::new_v4()))
    }

    fn sample(model: Option<&str>) -> DocIndex {
        let mut ix = DocIndex::build(&[(1, "The quarterly revenue grew in Europe.".into()), (2, "Badge in at the front desk.".into())]);
        if let Some(m) = model {
            ix.vectors = Some(vec![vec![1.0, 0.0, 0.5], vec![0.0, 1.0, -0.25]]);
            ix.model = Some(m.to_string());
        }
        ix
    }

    fn age(dir: &Path, key: &str, days: u64) {
        let f = std::fs::OpenOptions::new().write(true).open(path_for(dir, key).unwrap()).unwrap();
        f.set_modified(SystemTime::now() - Duration::from_secs(days * 24 * 3600)).unwrap();
    }

    #[test]
    fn keyword_index_round_trips_and_still_searches() {
        let d = tmp();
        save(&d, "abc", &sample(None)).unwrap();
        let ix = load(&d, "abc", None).expect("saved index loads");
        assert_eq!(ix.chunks.len(), 2);
        assert_eq!(ix.retrieve("badge front desk", None, 1)[0].page, 2);
        assert!(ix.vectors.is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn vectors_are_reused_only_by_the_same_model() {
        let d = tmp();
        save(&d, "abc", &sample(Some("embed-a"))).unwrap();
        let ix = load(&d, "abc", Some("embed-a")).expect("same model");
        assert_eq!(ix.vectors.as_ref().unwrap()[1], vec![0.0, 1.0, -0.25]);
        assert_eq!(ix.model.as_deref(), Some("embed-a"));
        assert!(load(&d, "abc", Some("embed-b")).is_none(), "another model must re-embed");
        let kw = load(&d, "abc", None).expect("no model: keyword only");
        assert!(kw.vectors.is_none() && kw.model.is_none());
        // Saved without vectors, but a model is active now: it has to be embedded.
        save(&d, "plain", &sample(None)).unwrap();
        assert!(load(&d, "plain", Some("embed-a")).is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn damaged_or_missing_files_are_a_miss() {
        let d = tmp();
        assert!(load(&d, "nope", None).is_none());
        save(&d, "abc", &sample(Some("m"))).unwrap();
        let p = path_for(&d, "abc").unwrap();
        let mut bytes = std::fs::read(&p).unwrap();
        bytes.truncate(bytes.len() - 3);
        std::fs::write(&p, &bytes).unwrap();
        assert!(load(&d, "abc", Some("m")).is_none());
        std::fs::write(&p, b"garbage").unwrap();
        assert!(load(&d, "abc", None).is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn key_cannot_escape_the_cache_folder() {
        let p = path_for(Path::new("/c"), "../../etc").unwrap();
        assert_eq!(p, Path::new("/c").join("etc.vidx"));
        assert!(path_for(Path::new("/c"), "../..").is_err());
    }

    #[test]
    fn old_indexes_are_removed() {
        let d = tmp();
        save(&d, "old", &sample(None)).unwrap();
        save(&d, "fresh", &sample(None)).unwrap();
        age(&d, "old", 31);
        age(&d, "fresh", 29);
        let r = prune_default(&d);
        assert_eq!(r.removed, 1);
        assert!(load(&d, "old", None).is_none());
        assert!(load(&d, "fresh", None).is_some());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn over_the_size_limit_the_least_recently_used_go_first() {
        let d = tmp();
        for k in ["a", "b", "c"] {
            save(&d, k, &sample(None)).unwrap();
        }
        let one = stats(&d).total_bytes / 3;
        age(&d, "a", 5);
        age(&d, "b", 1);
        age(&d, "c", 3);
        // Room for two: "a" (oldest use) goes, then nothing more.
        let r = prune(&d, SystemTime::now(), Duration::from_secs(30 * 24 * 3600), one * 2 + one / 2);
        assert_eq!(r.removed, 1);
        assert!(load(&d, "a", None).is_none());
        assert!(path_for(&d, "b").unwrap().exists() && path_for(&d, "c").unwrap().exists());
        // A load counts as a use: after loading "c", "b" is now the least recently used.
        age(&d, "b", 2);
        age(&d, "c", 4);
        load(&d, "c", None).unwrap();
        let r = prune(&d, SystemTime::now(), Duration::from_secs(30 * 24 * 3600), one + one / 2);
        assert_eq!(r.removed, 1);
        assert!(path_for(&d, "c").unwrap().exists() && !path_for(&d, "b").unwrap().exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn clear_removes_everything_and_reports_bytes() {
        let d = tmp();
        save(&d, "a", &sample(None)).unwrap();
        save(&d, "b", &sample(Some("m"))).unwrap();
        let before = stats(&d);
        assert_eq!(before.documents, 2);
        assert_eq!(clear(&d), before.total_bytes);
        assert_eq!(stats(&d), IndexCacheStats::default());
        let _ = std::fs::remove_dir_all(&d);
    }
}
