//! A private copy of an open document, kept for the session.
//!
//! Save writes edits into the user's file. The viewer reads that file by byte range, so it must not keep reading the
//! file Save replaces. The first Save therefore copies the untouched file here; the viewer reads the copy, and every
//! Save is written from the copy (original + all edits made this session). That is what lets Undo reach back past a save.
//! The copy is deleted when the document is closed, and stale ones are removed at the next copy.
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// `<unique>-<file name>`: unique per call so two documents with the same name never share a copy.
pub fn unique_name(original: &Path, nonce: u128) -> String {
    let name = original.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "document.pdf".into());
    format!("{nonce:x}-{name}")
}

/// Whether `path` is a file inside `dir` (after resolving `..` and links). Only such files may be deleted by `pdf_session_drop`.
pub fn is_inside(dir: &Path, path: &Path) -> bool {
    match (std::fs::canonicalize(dir), std::fs::canonicalize(path)) {
        (Ok(d), Ok(p)) => p.starts_with(&d) && p != d,
        _ => false,
    }
}

/// Remove copies older than `max_age` (left behind by a crash).
pub fn purge_older_than(dir: &Path, max_age: Duration) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let now = SystemTime::now();
    for e in rd.flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| now.duration_since(t).ok()).is_some_and(|age| age > max_age);
        if old {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

pub fn new_copy(dir: &Path, original: &Path) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    purge_older_than(dir, Duration::from_secs(60 * 60 * 24));
    let nonce = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0) ^ u128::from(std::process::id());
    let dest = dir.join(unique_name(original, nonce));
    std::fs::copy(original, &dest)?;
    Ok(dest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copy_is_separate_from_the_original_and_deletable_only_inside_dir() {
        let tmp = tempfile::tempdir().unwrap();
        let orig = tmp.path().join("a.pdf");
        std::fs::write(&orig, b"one").unwrap();
        let dir = tmp.path().join("sessions");
        let copy = new_copy(&dir, &orig).unwrap();
        std::fs::write(&orig, b"two").unwrap();
        assert_eq!(std::fs::read(&copy).unwrap(), b"one");
        assert!(is_inside(&dir, &copy));
        assert!(!is_inside(&dir, &orig));
        assert!(!is_inside(&dir, &dir.join("..").join("a.pdf")));
    }

    #[test]
    fn two_copies_of_the_same_name_differ() {
        assert_ne!(unique_name(Path::new("x/a.pdf"), 1), unique_name(Path::new("y/a.pdf"), 2));
    }
}
