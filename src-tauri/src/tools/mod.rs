//! The agent's toolbox.
//!
//! Two kinds of tools share one registry so the model sees a single list:
//!  - Backend tools run here in Rust on files (sanitize, optimize, merge, split, compare, ...).
//!    They NEVER overwrite the source: output goes to a new file next to it and the path is returned.
//!  - Frontend tools need the live viewer (page text with coordinates, selection, annotations,
//!    rendering). The agent loop forwards them to the webview and waits for the result.
//!
//! To add a tool: add a `ToolSpec` in `specs()`, then implement it in `run_backend` (backend) or in
//! `src/lib/agentTools.ts` (frontend). docs/TOOLS.md has the full checklist.
pub mod diff;
pub mod external;
pub mod ocr;
pub mod optimize;
pub mod pdfutil;
pub mod redact;
pub mod sanitize;
pub mod scan;

use crate::error::{AppError, AppResult};
use crate::pdf::{self, organize, parse_ranges};
use crate::settings::Settings;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Backend,
    Frontend,
}

pub struct ToolSpec {
    pub name: &'static str,
    pub description: &'static str,
    pub parameters: Value,
    pub side: Side,
}

fn obj(props: Value, required: &[&str]) -> Value {
    json!({ "type": "object", "properties": props, "required": required })
}

const PATH_NOTE: &str = "Absolute path to a PDF. Omit to use the document that is open.";

pub fn specs() -> Vec<ToolSpec> {
    use Side::*;
    let path = json!({ "type": "string", "description": PATH_NOTE });
    vec![
        // ---------------------------------------------------------------- reading and navigating (frontend)
        ToolSpec { name: "get_document_info", side: Frontend,
            description: "Page count, title, author, whether it has text, forms or an outline.",
            parameters: obj(json!({}), &[]) },
        ToolSpec { name: "get_page_text", side: Frontend,
            description: "The text of one page (1-based), in reading order.",
            parameters: obj(json!({ "page": { "type": "integer", "minimum": 1 } }), &["page"]) },
        ToolSpec { name: "search_document", side: Backend,
            description: "Find the passages most relevant to a question in the open document and in every file the user attached to this chat. Returns page numbers and text; passages from another file also name it. Use before answering questions about the documents.",
            parameters: obj(json!({ "query": { "type": "string" }, "k": { "type": "integer", "minimum": 1, "maximum": 12 } }), &["query"]) },
        ToolSpec { name: "list_files", side: Backend,
            description: "List the readable files (PDF, text, images) inside the folders the user attached to this chat. Only attached folders can be listed.",
            parameters: obj(json!({ "folder": { "type": "string", "description": "Absolute path of one attached folder. Omit to list all of them." }, "match": { "type": "string", "description": "Only files whose path contains this text." } }), &[]) },
        ToolSpec { name: "read_file", side: Backend,
            description: "Read a text file the user attached, or one inside an attached folder, up to 12000 characters at a time (pass offset to continue). For PDFs use search_document instead.",
            parameters: obj(json!({ "path": { "type": "string", "description": "Absolute path, or a path relative to an attached folder." }, "offset": { "type": "integer", "minimum": 0 } }), &["path"]) },
        ToolSpec { name: "find_text", side: Frontend,
            description: "Search the open document for text or a regular expression. Returns matches with page numbers and a snippet.",
            parameters: obj(json!({
                "query": { "type": "string" },
                "regex": { "type": "boolean", "description": "Treat query as a JavaScript regular expression." },
                "caseSensitive": { "type": "boolean" },
                "limit": { "type": "integer", "minimum": 1, "maximum": 500 },
            }), &["query"]) },
        ToolSpec { name: "go_to_page", side: Frontend,
            description: "Scroll the viewer to a page.",
            parameters: obj(json!({ "page": { "type": "integer", "minimum": 1 } }), &["page"]) },
        // ---------------------------------------------------------------- annotating (frontend)
        ToolSpec { name: "highlight_matches", side: Frontend,
            description: "Highlight every match of a text or regular expression with a colour. Adds real annotations.",
            parameters: obj(json!({
                "query": { "type": "string" }, "regex": { "type": "boolean" }, "caseSensitive": { "type": "boolean" },
                "color": { "type": "string", "enum": ["yellow", "green", "blue", "pink", "orange"] },
                "style": { "type": "string", "enum": ["highlight", "underline", "strikeout"] },
            }), &["query"]) },
        ToolSpec { name: "add_note", side: Frontend,
            description: "Add a sticky note on a page. Give nearText to anchor it beside a phrase; otherwise it goes in the top-left margin.",
            parameters: obj(json!({ "page": { "type": "integer", "minimum": 1 }, "text": { "type": "string" }, "nearText": { "type": "string" } }), &["page", "text"]) },
        ToolSpec { name: "fill_form_field", side: Frontend,
            description: "Set a form field by its name. Booleans for checkboxes, strings for text, choice and radio fields.",
            parameters: obj(json!({ "name": { "type": "string" }, "value": { "type": ["string", "boolean"] } }), &["name", "value"]) },
        // ---------------------------------------------------------------- redaction (frontend, then Rust flatten)
        ToolSpec { name: "mark_redactions", side: Frontend,
            description: "Mark text for redaction. Marks are previews until apply_redactions runs. Use presets for personal data (email, phone, ssn, creditCard, iban, ipAddress, date) and/or your own regular expressions or exact phrases.",
            parameters: obj(json!({
                "presets": { "type": "array", "items": { "type": "string", "enum": ["email", "phone", "ssn", "creditCard", "iban", "ipAddress", "date"] } },
                "patterns": { "type": "array", "items": { "type": "string" }, "description": "JavaScript regular expressions." },
                "phrases": { "type": "array", "items": { "type": "string" }, "description": "Exact text to match." },
            }), &[]) },
        ToolSpec { name: "apply_redactions", side: Frontend,
            description: "Permanently burn all marked redactions into a NEW file: affected pages are flattened so the original text is gone. Returns the new file path.",
            parameters: obj(json!({}), &[]) },
        // ---------------------------------------------------------------- scans and export (frontend-orchestrated)
        ToolSpec { name: "ocr_document", side: Frontend,
            description: "Clean up a scanned document (flatten background, straighten pages) and add a searchable text layer. Writes a NEW file.",
            parameters: obj(json!({
                "language": { "type": "string", "description": "Tesseract language code(s), e.g. eng, kat, eng+deu." },
                "clean": { "type": "boolean" }, "deskew": { "type": "boolean" },
            }), &[]) },
        ToolSpec { name: "export_document", side: Frontend,
            description: "Extract the document's text and structure to a new file: txt, markdown, html or json.",
            parameters: obj(json!({ "format": { "type": "string", "enum": ["txt", "markdown", "html", "json"] } }), &["format"]) },
        ToolSpec { name: "read_aloud", side: Frontend,
            description: "Read part of the document aloud with the selected voice.",
            parameters: obj(json!({ "fromPage": { "type": "integer", "minimum": 1 }, "toPage": { "type": "integer", "minimum": 1 } }), &["fromPage"]) },
        // ---------------------------------------------------------------- file tools (backend)
        ToolSpec { name: "sanitize_document", side: Backend,
            description: "Remove hidden and identifying data: metadata, comments, attachments, JavaScript, hidden layers, form-field values, thumbnails. Writes a NEW file and reports what was removed.",
            parameters: obj(json!({
                "path": path,
                "options": { "type": "object", "description": "Set any of metadata, comments, attachments, javascript, hiddenLayers, formValues, thumbnails to false to keep that data." },
            }), &[]) },
        ToolSpec { name: "optimize_document", side: Backend,
            description: "Make the file smaller: remove unused objects, compress streams and images. engine 'ghostscript' also subsets fonts and downsamples every image type (needs Ghostscript).",
            parameters: obj(json!({
                "path": path,
                "level": { "type": "string", "enum": ["low", "medium", "high"] },
                "engine": { "type": "string", "enum": ["builtin", "ghostscript"] },
            }), &[]) },
        ToolSpec { name: "linearize_document", side: Backend,
            description: "Reorganise the file for fast web viewing (first page shows before the whole file downloads). Needs qpdf.",
            parameters: obj(json!({ "path": path }), &[]) },
        ToolSpec { name: "convert_to_pdfa", side: Backend,
            description: "Convert to PDF/A-2b for archiving. Needs Ghostscript. The result is not validated.",
            parameters: obj(json!({ "path": path }), &[]) },
        ToolSpec { name: "merge_documents", side: Backend,
            description: "Combine PDFs in the given order into one new file.",
            parameters: obj(json!({ "paths": { "type": "array", "items": { "type": "string" }, "minItems": 2 } }), &["paths"]) },
        ToolSpec { name: "split_document", side: Backend,
            description: "Split into several new files, either by page ranges (one file per range) or every N pages.",
            parameters: obj(json!({
                "path": path,
                "ranges": { "type": "array", "items": { "type": "string" }, "description": "e.g. [\"1-3\", \"4-9\", \"10-\"]" },
                "every": { "type": "integer", "minimum": 1 },
            }), &[]) },
        ToolSpec { name: "extract_pages", side: Backend,
            description: "Copy selected pages into a new file. Order is kept, so \"3,1\" puts page 3 first.",
            parameters: obj(json!({ "path": path, "pages": { "type": "string", "description": "e.g. 1-3, 5, 8-" } }), &["pages"]) },
        ToolSpec { name: "rotate_pages", side: Backend,
            description: "Rotate pages clockwise and write a new file.",
            parameters: obj(json!({ "path": path, "pages": { "type": "string" }, "degrees": { "type": "integer", "enum": [90, 180, 270] } }), &["pages", "degrees"]) },
        ToolSpec { name: "delete_pages", side: Backend,
            description: "Remove pages and write a new file.",
            parameters: obj(json!({ "path": path, "pages": { "type": "string" } }), &["pages"]) },
        ToolSpec { name: "compare_documents", side: Backend,
            description: "Compare two PDFs page by page and word by word. Returns which pages changed and what text was added or removed.",
            parameters: obj(json!({ "pathA": path, "pathB": { "type": "string", "description": "Absolute path to the second PDF." } }), &["pathB"]) },
    ]
}

/// OpenAI-style `tools` array. Talk mode sends none.
pub fn openai_tools() -> Value {
    Value::Array(
        specs()
            .into_iter()
            .map(|s| json!({ "type": "function", "function": { "name": s.name, "description": s.description, "parameters": s.parameters } }))
            .collect(),
    )
}

pub fn side_of(name: &str) -> Option<Side> {
    specs().into_iter().find(|s| s.name == name).map(|s| s.side)
}

pub struct ToolContext {
    pub settings: Settings,
    pub doc_path: Option<String>,
}

fn path_arg(args: &Value, key: &str, ctx: &ToolContext) -> AppResult<PathBuf> {
    let p = args[key].as_str().map(|s| s.to_string()).or_else(|| if key == "path" || key == "pathA" { ctx.doc_path.clone() } else { None });
    let p = p.ok_or_else(|| AppError::msg("No document is open and no file path was given."))?;
    let pb = PathBuf::from(p);
    if !pb.is_file() {
        return Err(AppError::msg(format!("File not found: {}", pb.display())));
    }
    Ok(pb)
}

fn done(message: impl Into<String>, out: Option<&Path>, extra: Value) -> Value {
    let mut v = json!({ "ok": true, "message": message.into() });
    if let Some(p) = out {
        v["outputPath"] = json!(p.to_string_lossy());
    }
    if !extra.is_null() {
        v["details"] = extra;
    }
    v
}

fn size_of(p: &Path) -> u64 {
    std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

fn kb(n: u64) -> String {
    if n >= 1_048_576 { format!("{:.1} MB", n as f64 / 1_048_576.0) } else { format!("{} KB", (n + 512) / 1024) }
}

pub fn page_texts(doc: &lopdf::Document) -> Vec<String> {
    (1..=doc.get_pages().len() as u32).map(|n| doc.extract_text(&[n]).unwrap_or_default()).collect()
}

/// Run a backend tool. Heavy lopdf work is moved to the blocking pool.
pub async fn run_backend(name: &str, args: Value, ctx: &ToolContext) -> AppResult<Value> {
    let rt = &ctx.settings.runtime;
    match name {
        "sanitize_document" => {
            let src = path_arg(&args, "path", ctx)?;
            let opts: sanitize::SanitizeOptions = if args["options"].is_object() { serde_json::from_value(args["options"].clone())? } else { Default::default() };
            let out = pdf::sibling_output(&src, "sanitized");
            let (s2, o2) = (src.clone(), out.clone());
            let report = tokio::task::spawn_blocking(move || -> AppResult<sanitize::SanitizeReport> {
                let mut doc = pdf::load(&s2)?;
                let r = sanitize::sanitize(&mut doc, &opts)?;
                pdf::save(&mut doc, &o2)?;
                Ok(r)
            })
            .await??;
            let n: u32 = report.removed.iter().map(|r| r.count).sum();
            Ok(done(
                if n == 0 { "No hidden data found. Saved a clean copy anyway.".to_string() } else { format!("Removed {} item(s) of hidden data.", n) },
                Some(&out),
                serde_json::to_value(&report)?,
            ))
        }
        "optimize_document" => {
            let src = path_arg(&args, "path", ctx)?;
            let level: optimize::Level = serde_json::from_value(args.get("level").cloned().unwrap_or(json!("medium")))?;
            let out = pdf::sibling_output(&src, "optimized");
            let before = size_of(&src);
            let mut details = Value::Null;
            if args["engine"].as_str() == Some("ghostscript") {
                optimize::ghostscript_optimize(rt.ghostscript.as_deref(), &src, &out, level).await?;
            } else {
                let (s2, o2) = (src.clone(), out.clone());
                let rep = tokio::task::spawn_blocking(move || -> AppResult<optimize::OptimizeReport> {
                    let mut doc = pdf::load(&s2)?;
                    let r = optimize::optimize_builtin(&mut doc, level, true)?;
                    pdf::save(&mut doc, &o2)?;
                    Ok(r)
                })
                .await??;
                details = serde_json::to_value(rep)?;
            }
            let after = size_of(&out);
            Ok(done(format!("{} → {}", kb(before), kb(after)), Some(&out), details))
        }
        "linearize_document" => {
            let src = path_arg(&args, "path", ctx)?;
            let out = pdf::sibling_output(&src, "web");
            optimize::linearize(rt.qpdf.as_deref(), &src, &out).await?;
            Ok(done("Saved a copy that opens quickly on the web.", Some(&out), Value::Null))
        }
        "convert_to_pdfa" => {
            let src = path_arg(&args, "path", ctx)?;
            let out = pdf::sibling_output(&src, "pdfa");
            optimize::to_pdfa(rt.ghostscript.as_deref(), &src, &out).await?;
            Ok(done("Converted to PDF/A-2b. The result was not validated.", Some(&out), Value::Null))
        }
        "merge_documents" => {
            let paths: Vec<String> = serde_json::from_value(args["paths"].clone()).map_err(|_| AppError::msg("paths must be a list of file paths."))?;
            if paths.len() < 2 {
                return Err(AppError::msg("Pick at least two documents to merge."));
            }
            let first = PathBuf::from(&paths[0]);
            let out = pdf::sibling_output(&first, "merged");
            let o2 = out.clone();
            let pages = tokio::task::spawn_blocking(move || -> AppResult<usize> {
                let docs = paths.iter().map(|p| pdf::load(Path::new(p))).collect::<AppResult<Vec<_>>>()?;
                let mut merged = pdf::merge::merge(docs)?;
                let n = merged.get_pages().len();
                pdf::save(&mut merged, &o2)?;
                Ok(n)
            })
            .await??;
            Ok(done(format!("Merged into one document with {pages} pages."), Some(&out), Value::Null))
        }
        "split_document" => {
            let src = path_arg(&args, "path", ctx)?;
            let ranges: Option<Vec<String>> = serde_json::from_value(args["ranges"].clone()).ok();
            let every = args["every"].as_u64().map(|n| n as u32);
            if ranges.is_none() && every.is_none() {
                return Err(AppError::msg("Give either ranges or every."));
            }
            let s2 = src.clone();
            let outs = tokio::task::spawn_blocking(move || -> AppResult<Vec<PathBuf>> {
                let doc = pdf::load(&s2)?;
                let total = doc.get_pages().len() as u32;
                let parts: Vec<lopdf::Document> = match (&ranges, every) {
                    (Some(rs), _) => rs.iter().map(|r| organize::extract(&doc, &parse_ranges(r, total)?)).collect::<AppResult<_>>()?,
                    (None, Some(n)) => organize::split_every(&doc, n)?,
                    _ => unreachable!(),
                };
                let mut paths = vec![];
                for (i, mut d) in parts.into_iter().enumerate() {
                    let p = pdf::sibling_output(&s2, &format!("part-{}", i + 1));
                    pdf::save(&mut d, &p)?;
                    paths.push(p);
                }
                Ok(paths)
            })
            .await??;
            let list: Vec<String> = outs.iter().map(|p| p.to_string_lossy().to_string()).collect();
            Ok(json!({ "ok": true, "message": format!("Created {} files.", list.len()), "outputPaths": list, "outputPath": list.first() }))
        }
        "extract_pages" | "rotate_pages" | "delete_pages" => {
            let src = path_arg(&args, "path", ctx)?;
            let spec = args["pages"].as_str().ok_or_else(|| AppError::msg("pages is required."))?.to_string();
            let degrees = args["degrees"].as_i64().unwrap_or(0) as i32;
            let tool = name.to_string();
            let suffix = match name { "extract_pages" => "extract", "rotate_pages" => "rotated", _ => "trimmed" };
            let out = pdf::sibling_output(&src, suffix);
            let (s2, o2) = (src.clone(), out.clone());
            let count = tokio::task::spawn_blocking(move || -> AppResult<usize> {
                let mut doc = pdf::load(&s2)?;
                let total = doc.get_pages().len() as u32;
                let sel = parse_ranges(&spec, total)?;
                let ops: Vec<organize::PageOp> = match tool.as_str() {
                    "extract_pages" => sel.iter().map(|p| organize::PageOp { source: *p, rotate: 0 }).collect(),
                    "rotate_pages" => (1..=total).map(|p| organize::PageOp { source: p, rotate: if sel.contains(&p) { degrees } else { 0 } }).collect(),
                    _ => (1..=total).filter(|p| !sel.contains(p)).map(|p| organize::PageOp { source: p, rotate: 0 }).collect(),
                };
                organize::organize(&mut doc, &ops)?;
                pdf::save(&mut doc, &o2)?;
                Ok(ops.len())
            })
            .await??;
            Ok(done(format!("Saved a document with {count} pages."), Some(&out), Value::Null))
        }
        "compare_documents" => {
            let a = path_arg(&args, "pathA", ctx)?;
            let b = path_arg(&args, "pathB", ctx)?;
            let report = tokio::task::spawn_blocking(move || -> AppResult<diff::DiffReport> {
                let (da, db) = (pdf::load(&a)?, pdf::load(&b)?);
                Ok(diff::diff_pages(&page_texts(&da), &page_texts(&db)))
            })
            .await??;
            let msg = if report.identical {
                "The two documents have identical text.".to_string()
            } else {
                format!("{} page(s) changed, {} added, {} removed; {} words added and {} removed.", report.pages_changed, report.pages_added, report.pages_removed, report.words_inserted, report.words_deleted)
            };
            Ok(done(msg, None, serde_json::to_value(&report)?))
        }
        other => Err(AppError::msg(format!("Unknown tool: {other}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn registry_is_well_formed() {
        let s = specs();
        let names: HashSet<_> = s.iter().map(|t| t.name).collect();
        assert_eq!(names.len(), s.len(), "duplicate tool names");
        for t in &s {
            assert_eq!(t.parameters["type"], "object", "{}", t.name);
            assert!(t.description.len() > 20, "{}", t.name);
        }
        assert_eq!(side_of("sanitize_document"), Some(Side::Backend));
        assert_eq!(side_of("find_text"), Some(Side::Frontend));
        assert_eq!(side_of("nope"), None);
    }

    fn ctx(doc: Option<&Path>) -> ToolContext {
        ToolContext { settings: Settings::default(), doc_path: doc.map(|p| p.to_string_lossy().to_string()) }
    }

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("vellum-tools-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[tokio::test]
    async fn split_extract_merge_compare_end_to_end() {
        let dir = tmp();
        let src = dir.join("book.pdf");
        pdf::testutil::make_pdf(&["alpha", "beta", "gamma", "delta"]).save(&src).unwrap();
        let c = ctx(Some(&src));

        let r = run_backend("split_document", json!({ "ranges": ["1-2", "3-"] }), &c).await.unwrap();
        let parts: Vec<String> = serde_json::from_value(r["outputPaths"].clone()).unwrap();
        assert_eq!(parts.len(), 2);
        assert_eq!(pdf::load(Path::new(&parts[1])).unwrap().get_pages().len(), 2);

        let r = run_backend("merge_documents", json!({ "paths": [parts[1], parts[0]] }), &c).await.unwrap();
        let merged = pdf::load(Path::new(r["outputPath"].as_str().unwrap())).unwrap();
        assert_eq!(merged.extract_text(&[1]).unwrap().trim(), "gamma");

        let r = run_backend("rotate_pages", json!({ "pages": "2", "degrees": 90 }), &c).await.unwrap();
        let rotated = pdf::load(Path::new(r["outputPath"].as_str().unwrap())).unwrap();
        let p2 = rotated.get_pages()[&2];
        assert_eq!(rotated.get_dictionary(p2).unwrap().get(b"Rotate").unwrap().as_i64().unwrap(), 90);

        let r = run_backend("delete_pages", json!({ "pages": "1,4" }), &c).await.unwrap();
        let trimmed = pdf::load(Path::new(r["outputPath"].as_str().unwrap())).unwrap();
        assert_eq!(trimmed.get_pages().len(), 2);

        let r = run_backend("compare_documents", json!({ "pathB": r["outputPath"] }), &c).await.unwrap();
        assert_eq!(r["details"]["pagesRemoved"], 2);
        assert!(src.exists(), "source must never be modified or removed");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn sanitize_writes_a_new_file_and_leaves_the_source() {
        let dir = tmp();
        let src = dir.join("a.pdf");
        let mut d = pdf::testutil::make_pdf(&["hello"]);
        let info = d.add_object(lopdf::dictionary! { "Author" => lopdf::Object::string_literal("Someone") });
        d.trailer.set("Info", info);
        d.save(&src).unwrap();
        let before = std::fs::read(&src).unwrap();
        let r = run_backend("sanitize_document", json!({}), &ctx(Some(&src))).await.unwrap();
        let out = PathBuf::from(r["outputPath"].as_str().unwrap());
        assert_ne!(out, src);
        assert_eq!(std::fs::read(&src).unwrap(), before);
        assert!(!String::from_utf8_lossy(&std::fs::read(&out).unwrap()).contains("Someone"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn missing_document_and_unknown_tool_are_clear_errors() {
        let e = run_backend("sanitize_document", json!({}), &ctx(None)).await.unwrap_err().to_string();
        assert!(e.contains("No document is open"));
        assert!(run_backend("nope", json!({}), &ctx(None)).await.is_err());
    }
}
