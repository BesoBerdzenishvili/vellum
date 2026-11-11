//! Files a chat may read: which kinds exist, folder scanning, the path check that keeps the assistant
//! inside what the user attached, and plain-text reading.
//!
//! Everything here is read-only. Nothing in this module writes, moves or deletes a user's file.
use crate::error::{AppError, AppResult};
use serde::Serialize;
use serde_json::{json, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

/// A folder is scanned for at most this many files.
pub const MAX_FOLDER_FILES: usize = 3000;
/// Larger text files are cut here when read or indexed.
pub const MAX_TEXT_BYTES: u64 = 4 * 1024 * 1024;
const MAX_DEPTH: usize = 8;

const TEXT_EXTS: &[&str] = &["txt", "md", "markdown", "csv", "tsv", "json", "log", "xml", "html", "htm", "yaml", "yml", "toml", "ini", "srt", "vtt", "tex"];
const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "webp"];

/// "pdf", "text" or "image"; None for anything the assistant cannot read.
pub fn kind_of(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if ext == "pdf" {
        Some("pdf")
    } else if TEXT_EXTS.contains(&ext.as_str()) {
        Some("text")
    } else if IMAGE_EXTS.contains(&ext.as_str()) {
        Some("image")
    } else {
        None
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScannedFile {
    pub path: String,
    /// Path inside the folder, with `/` separators.
    pub name: String,
    pub size: u64,
    pub kind: &'static str,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FolderScan {
    pub files: Vec<ScannedFile>,
    /// True when the folder has more readable files than `MAX_FOLDER_FILES`.
    pub truncated: bool,
}

fn skipped_dir(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules" || name == "target"
}

/// Readable files in a folder (PDFs, text, images), sorted by path. Hidden folders, `node_modules` and `target` are skipped, links are not followed.
pub fn scan_folder(root: &Path) -> AppResult<FolderScan> {
    if !root.is_dir() {
        return Err(AppError::msg(format!("{} is not a folder.", root.display())));
    }
    let mut files = vec![];
    let mut truncated = false;
    let walker = WalkDir::new(root)
        .max_depth(MAX_DEPTH)
        .follow_links(false)
        .sort_by_file_name()
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            if e.depth() == 0 {
                return true;
            }
            if e.file_type().is_dir() {
                return !skipped_dir(&name);
            }
            !name.starts_with('.')
        });
    for entry in walker.filter_map(|e| e.ok()) {
        if !entry.file_type().is_file() {
            continue;
        }
        let Some(kind) = kind_of(entry.path()) else { continue };
        if files.len() >= MAX_FOLDER_FILES {
            truncated = true;
            break;
        }
        let rel = entry.path().strip_prefix(root).unwrap_or(entry.path()).to_string_lossy().replace('\\', "/");
        files.push(ScannedFile { path: entry.path().to_string_lossy().to_string(), name: rel, size: entry.metadata().map(|m| m.len()).unwrap_or(0), kind });
    }
    Ok(FolderScan { files, truncated })
}

/// True when `path` is one of the attached files, or inside one of the attached folders.
/// Both sides are resolved first, so `..` and links cannot lead out.
pub fn is_granted(path: &Path, grants: &[String]) -> bool {
    let Ok(real) = path.canonicalize() else { return false };
    grants.iter().any(|g| {
        let g = Path::new(g);
        match g.canonicalize() {
            Ok(gr) if gr.is_dir() => real.starts_with(&gr),
            Ok(gr) => real == gr,
            Err(_) => false,
        }
    })
}

/// Text of a plain-text file, cut at `MAX_TEXT_BYTES`. HTML and XML lose their tags.
pub fn read_text(path: &Path) -> AppResult<String> {
    let mut buf = vec![];
    std::fs::File::open(path)?.take(MAX_TEXT_BYTES).read_to_end(&mut buf)?;
    let text = String::from_utf8_lossy(&buf).to_string();
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    Ok(if matches!(ext.as_str(), "html" | "htm" | "xml") { strip_markup(&text) } else { text })
}

fn strip_markup(s: &str) -> String {
    let blocks = regex::Regex::new(r"(?is)<(script|style)[^>]*>.*?</(script|style)>").expect("static regex");
    let tags = regex::Regex::new(r"(?s)<[^>]*>").expect("static regex");
    let spaces = regex::Regex::new(r"[ \t]{2,}").expect("static regex");
    let no_blocks = blocks.replace_all(s, " ");
    let no_tags = tags.replace_all(&no_blocks, " ");
    spaces.replace_all(&no_tags, " ").to_string()
}

const LIST_LIMIT: usize = 300;
const READ_CHARS: usize = 12_000;

/// The agent's `list_files` tool: what is inside the attached folders.
pub fn list_files_tool(grants: &[String], folder: Option<&str>, filter: Option<&str>) -> AppResult<Value> {
    let folders: Vec<PathBuf> = match folder {
        Some(f) if !f.trim().is_empty() => {
            let p = PathBuf::from(f);
            if !p.is_dir() || !is_granted(&p, grants) {
                return Err(AppError::msg("That folder is not attached to this chat."));
            }
            vec![p]
        }
        _ => grants.iter().map(PathBuf::from).filter(|p| p.is_dir()).collect(),
    };
    if folders.is_empty() {
        return Err(AppError::msg("No folder is attached to this chat."));
    }
    let needle = filter.map(|f| f.to_lowercase()).filter(|f| !f.is_empty());
    let mut all = vec![];
    let mut cut = false;
    for f in &folders {
        let scan = scan_folder(f)?;
        cut |= scan.truncated;
        all.extend(scan.files);
    }
    if let Some(n) = &needle {
        all.retain(|f| f.name.to_lowercase().contains(n));
    }
    let total = all.len();
    all.truncate(LIST_LIMIT);
    Ok(json!({ "ok": true, "total": total, "shown": all.len(), "folderTruncated": cut, "files": all }))
}

/// The agent's `read_file` tool: a window of an attached text file.
pub fn read_file_tool(grants: &[String], path: &str, offset: usize) -> AppResult<Value> {
    let mut candidate = PathBuf::from(path);
    if candidate.is_relative() {
        if let Some(found) = grants.iter().map(|g| Path::new(g).join(path)).find(|p| p.is_file()) {
            candidate = found;
        }
    }
    if !candidate.is_file() {
        return Err(AppError::msg(format!("File not found: {path}")));
    }
    if !is_granted(&candidate, grants) {
        return Err(AppError::msg("That file is not attached to this chat, so it cannot be read."));
    }
    match kind_of(&candidate) {
        Some("text") => {}
        Some("pdf") => return Err(AppError::msg("This is a PDF. Use search_document to find passages in it.")),
        Some(_) => return Err(AppError::msg("This is an image. Images are only seen when the user attaches them and the model can read pictures.")),
        None => return Err(AppError::msg("This kind of file cannot be read.")),
    }
    let text = read_text(&candidate)?;
    let total = text.chars().count();
    let slice: String = text.chars().skip(offset).take(READ_CHARS).collect();
    let end = offset + slice.chars().count();
    let next: Option<usize> = if end < total { Some(end) } else { None };
    Ok(json!({ "ok": true, "path": candidate.to_string_lossy(), "offset": offset, "totalChars": total, "nextOffset": next, "text": slice }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("vellum-ctx-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn kinds() {
        assert_eq!(kind_of(Path::new("a.PDF")), Some("pdf"));
        assert_eq!(kind_of(Path::new("notes.md")), Some("text"));
        assert_eq!(kind_of(Path::new("scan.JPG")), Some("image"));
        assert_eq!(kind_of(Path::new("movie.mkv")), None);
        assert_eq!(kind_of(Path::new("noext")), None);
    }

    #[test]
    fn scan_skips_hidden_and_noise_and_sorts() {
        let d = tmp();
        std::fs::create_dir_all(d.join("sub")).unwrap();
        std::fs::create_dir_all(d.join(".git")).unwrap();
        std::fs::create_dir_all(d.join("node_modules")).unwrap();
        for f in ["b.txt", "a.pdf", "sub/c.md", "sub/pic.png", "skip.exe", ".secret.txt", ".git/x.txt", "node_modules/y.txt"] {
            std::fs::write(d.join(f), "x").unwrap();
        }
        let scan = scan_folder(&d).unwrap();
        let names: Vec<&str> = scan.files.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, vec!["a.pdf", "b.txt", "sub/c.md", "sub/pic.png"]);
        assert!(!scan.truncated);
        assert_eq!(scan.files[3].kind, "image");
        assert!(scan_folder(&d.join("a.pdf")).is_err());
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn grants_stay_inside_the_attached_folder() {
        let d = tmp();
        let inside = d.join("granted");
        let outside = d.join("other");
        std::fs::create_dir_all(&inside).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(inside.join("ok.txt"), "x").unwrap();
        std::fs::write(outside.join("secret.txt"), "x").unwrap();
        let grants = vec![inside.to_string_lossy().to_string()];
        assert!(is_granted(&inside.join("ok.txt"), &grants));
        assert!(!is_granted(&outside.join("secret.txt"), &grants));
        let sneaky = inside.join("..").join("other").join("secret.txt");
        assert!(!is_granted(&sneaky, &grants), "`..` must not escape the folder");
        assert!(!is_granted(&inside.join("missing.txt"), &grants), "files that do not exist are refused");

        let single = vec![outside.join("secret.txt").to_string_lossy().to_string()];
        assert!(is_granted(&outside.join("secret.txt"), &single));
        assert!(!is_granted(&inside.join("ok.txt"), &single));
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn html_loses_its_tags_and_scripts() {
        let d = tmp();
        let f = d.join("p.html");
        std::fs::write(&f, "<html><head><style>p{color:red}</style></head><body><script>alert(1)</script><p>Hello   <b>world</b></p></body></html>").unwrap();
        let t = read_text(&f).unwrap();
        assert!(t.contains("Hello") && t.contains("world"));
        assert!(!t.contains("alert") && !t.contains("color:red") && !t.contains('<'));
        let _ = std::fs::remove_dir_all(d);
    }
    #[test]
    fn list_and_read_tools_respect_the_grant() {
        let d = tmp();
        let granted = d.join("docs");
        std::fs::create_dir_all(&granted).unwrap();
        std::fs::write(granted.join("a.txt"), "x".repeat(13_000)).unwrap();
        std::fs::write(granted.join("b.pdf"), "x").unwrap();
        std::fs::write(d.join("outside.txt"), "no").unwrap();
        let grants = vec![granted.to_string_lossy().to_string()];

        let r = list_files_tool(&grants, None, None).unwrap();
        assert_eq!(r["total"], 2);
        let r = list_files_tool(&grants, None, Some("PDF")).unwrap();
        assert_eq!(r["total"], 1);
        let parent = d.to_string_lossy().to_string();
        assert!(list_files_tool(&grants, Some(parent.as_str()), None).is_err(), "a folder that was not attached");
        assert!(list_files_tool(&[], None, None).is_err());

        let r = read_file_tool(&grants, "a.txt", 0).unwrap();
        assert_eq!(r["text"].as_str().unwrap().len(), 12_000);
        assert_eq!(r["nextOffset"], 12_000);
        let r = read_file_tool(&grants, &granted.join("a.txt").to_string_lossy(), 12_000).unwrap();
        assert_eq!(r["text"].as_str().unwrap().len(), 1_000);
        assert!(r["nextOffset"].is_null());
        assert!(read_file_tool(&grants, &d.join("outside.txt").to_string_lossy(), 0).is_err());
        assert!(read_file_tool(&grants, "b.pdf", 0).unwrap_err().to_string().contains("search_document"));
        let _ = std::fs::remove_dir_all(d);
    }
}
