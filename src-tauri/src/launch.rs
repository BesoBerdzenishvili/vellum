//! Which command-line arguments are documents to open (PDFs and ebooks). Pure logic, no Tauri, so it is tested without a window.
use std::path::{Path, PathBuf};

/// File types Vellum opens: PDFs and ebooks.
pub const OPENABLE: &[&str] = &["pdf", "epub", "mobi", "azw", "azw3", "kf8", "fb2", "fbz", "cbz"];

/// Openable paths found in a process's arguments (`args[0]` is the program and is skipped).
/// Windows hands a double-clicked file over as a plain path; some shells give `file:///` URLs.
/// Relative paths are resolved against `cwd`. Files that do not exist are dropped. Each file appears once.
pub fn pdf_paths_from_args(args: &[String], cwd: Option<&Path>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for raw in args.iter().skip(1) {
        let arg = raw.trim().trim_matches('"');
        if arg.is_empty() || arg.starts_with('-') {
            continue;
        }
        let path = from_file_url(arg).unwrap_or_else(|| PathBuf::from(arg));
        if !path.extension().is_some_and(|e| OPENABLE.iter().any(|x| e.eq_ignore_ascii_case(x))) {
            continue;
        }
        let full = if path.is_absolute() { path } else { cwd.map(|c| c.join(&path)).unwrap_or(path) };
        if !full.is_file() {
            continue;
        }
        let s = full.to_string_lossy().into_owned();
        if !out.contains(&s) {
            out.push(s);
        }
    }
    out
}

/// `file:///C:/a%20b.pdf` → `C:/a b.pdf`; `file:///home/a.pdf` → `/home/a.pdf`.
fn from_file_url(arg: &str) -> Option<PathBuf> {
    let rest = arg.strip_prefix("file://")?;
    let rest = rest.strip_prefix("localhost").unwrap_or(rest);
    let bytes = rest.as_bytes();
    let mut dec = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok());
            if let Some(b) = hex {
                dec.push(b);
                i += 3;
                continue;
            }
        }
        dec.push(bytes[i]);
        i += 1;
    }
    let s = String::from_utf8(dec).ok()?;
    // A Windows drive path comes as "/C:/…": drop the leading slash.
    let b = s.as_bytes();
    let s = if b.len() > 2 && b[0] == b'/' && b[2] == b':' { s[1..].to_string() } else { s };
    Some(PathBuf::from(s))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn args(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn picks_existing_pdfs_and_skips_the_program_and_flags() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("A.PDF");
        let txt = dir.path().join("notes.txt");
        fs::write(&a, b"%PDF-1.4").unwrap();
        fs::write(&txt, b"x").unwrap();
        let got = pdf_paths_from_args(
            &args(&["vellum.pdf", "--flag", a.to_str().unwrap(), txt.to_str().unwrap(), "missing.pdf"]),
            None,
        );
        assert_eq!(got, vec![a.to_string_lossy().into_owned()]);
    }

    #[test]
    fn resolves_relative_paths_and_dedupes() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("b.pdf"), b"%PDF-1.4").unwrap();
        let got = pdf_paths_from_args(&args(&["vellum", "b.pdf", "b.pdf"]), Some(dir.path()));
        assert_eq!(got, vec![dir.path().join("b.pdf").to_string_lossy().into_owned()]);
    }

    #[test]
    fn reads_file_urls() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("my doc.pdf");
        fs::write(&p, b"%PDF-1.4").unwrap();
        let url = format!("file://{}", p.to_string_lossy().replace(' ', "%20"));
        if cfg!(unix) {
            assert_eq!(pdf_paths_from_args(&args(&["vellum", &url]), None), vec![p.to_string_lossy().into_owned()]);
        }
    }

    #[test]
    fn opens_ebooks_but_not_other_files() {
        let dir = tempfile::tempdir().unwrap();
        for n in ["a.epub", "b.MOBI", "c.azw3", "d.txt"] { fs::write(dir.path().join(n), b"x").unwrap(); }
        let names: Vec<String> = ["a.epub", "b.MOBI", "c.azw3", "d.txt"].iter().map(|n| dir.path().join(n).to_string_lossy().into_owned()).collect();
        let mut a = vec!["vellum".to_string()];
        a.extend(names.iter().cloned());
        assert_eq!(pdf_paths_from_args(&a, None), names[..3].to_vec());
    }

    #[test]
    fn decodes_windows_drive_urls() {
        assert_eq!(from_file_url("file:///C:/a%20b.pdf").unwrap(), PathBuf::from("C:/a b.pdf"));
    }
}
