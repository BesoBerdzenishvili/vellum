//! On-disk audio cache. One folder per document, one WAV per spoken chunk.
use crate::error::AppResult;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

pub fn chunk_key(engine_id: &str, voice: &str, text: &str) -> String {
    let mut h = Sha256::new();
    h.update(engine_id.as_bytes());
    h.update([0]);
    h.update(voice.as_bytes());
    h.update([0]);
    h.update(text.as_bytes());
    hex::encode(&h.finalize()[..16])
}

pub fn doc_dir(cache_root: &Path, doc_key: &str) -> PathBuf {
    // doc_key is a content hash computed by the caller; keep it filesystem-safe regardless.
    let safe: String = doc_key.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    cache_root.join(safe)
}

pub fn chunk_path(cache_root: &Path, doc_key: &str, key: &str) -> PathBuf {
    doc_dir(cache_root, doc_key).join(format!("{key}.wav"))
}

pub fn get(cache_root: &Path, doc_key: &str, key: &str) -> Option<PathBuf> {
    let p = chunk_path(cache_root, doc_key, key);
    p.is_file().then_some(p)
}

pub fn put(cache_root: &Path, doc_key: &str, key: &str, wav: &[u8]) -> AppResult<PathBuf> {
    let dir = doc_dir(cache_root, doc_key);
    std::fs::create_dir_all(&dir)?;
    let final_path = dir.join(format!("{key}.wav"));
    let tmp = dir.join(format!("{key}.tmp"));
    std::fs::write(&tmp, wav)?;
    std::fs::rename(tmp, &final_path)?;
    Ok(final_path)
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    pub total_bytes: u64,
    pub total_files: u64,
    pub documents: u64,
}

pub fn stats(cache_root: &Path) -> CacheStats {
    let mut s = CacheStats::default();
    let Ok(rd) = std::fs::read_dir(cache_root) else { return s };
    for d in rd.filter_map(|e| e.ok()).filter(|e| e.path().is_dir()) {
        s.documents += 1;
        for f in walkdir::WalkDir::new(d.path()).into_iter().filter_map(|e| e.ok()).filter(|e| e.file_type().is_file()) {
            s.total_files += 1;
            s.total_bytes += f.metadata().map(|m| m.len()).unwrap_or(0);
        }
    }
    s
}

/// Delete one document's audio (`Some(key)`) or everything (`None`). Returns bytes freed.
pub fn clear(cache_root: &Path, doc_key: Option<&str>) -> AppResult<u64> {
    let before = stats(cache_root).total_bytes;
    match doc_key {
        Some(k) => {
            let d = doc_dir(cache_root, k);
            if d.is_dir() {
                std::fs::remove_dir_all(d)?;
            }
        }
        None => {
            if cache_root.is_dir() {
                for e in std::fs::read_dir(cache_root)?.filter_map(|e| e.ok()) {
                    let p = e.path();
                    if p.is_dir() {
                        std::fs::remove_dir_all(p)?;
                    }
                }
            }
        }
    }
    Ok(before.saturating_sub(stats(cache_root).total_bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn put_get_clear_roundtrip() {
        let root = std::env::temp_dir().join(format!("vellum-test-{}", uuid::Uuid::new_v4()));
        let k = chunk_key("piper:en", "amy", "Hello world.");
        assert!(get(&root, "abc123", &k).is_none());
        put(&root, "abc123", &k, b"RIFFxxxx").unwrap();
        assert!(get(&root, "abc123", &k).is_some());
        assert_eq!(stats(&root).total_files, 1);
        let freed = clear(&root, None).unwrap();
        assert_eq!(freed, 8);
        assert!(get(&root, "abc123", &k).is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn key_changes_with_voice() {
        assert_ne!(chunk_key("e", "a", "t"), chunk_key("e", "b", "t"));
    }

    #[test]
    fn doc_key_cannot_escape_cache_root() {
        let p = doc_dir(Path::new("/c"), "../../etc");
        assert_eq!(p, Path::new("/c").join("etc"));
    }
}
