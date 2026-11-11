//! Optional external engines. Vellum works without them; features that need one explain how to install it.
use crate::error::{AppError, AppResult};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

pub fn which(exe: &str) -> Option<String> {
    let path = std::env::var_os("PATH")?;
    let names: Vec<String> = if cfg!(windows) && !exe.to_lowercase().ends_with(".exe") {
        vec![format!("{exe}.exe"), exe.to_string()]
    } else {
        vec![exe.to_string()]
    };
    for dir in std::env::split_paths(&path) {
        for n in &names {
            let p: PathBuf = dir.join(n);
            if p.is_file() {
                return Some(p.to_string_lossy().to_string());
            }
        }
    }
    None
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tool {
    Qpdf,
    Ghostscript,
    Tesseract,
}

impl Tool {
    pub fn label(self) -> &'static str {
        match self {
            Tool::Qpdf => "qpdf",
            Tool::Ghostscript => "Ghostscript",
            Tool::Tesseract => "Tesseract",
        }
    }
    fn candidates(self) -> &'static [&'static str] {
        match self {
            Tool::Qpdf => &["qpdf"],
            Tool::Ghostscript => &["gswin64c", "gswin32c", "gs"],
            Tool::Tesseract => &["tesseract"],
        }
    }
    pub fn install_hint(self) -> &'static str {
        match self {
            Tool::Qpdf => "Install qpdf (Windows: winget install QPDF.QPDF) or set its path in Settings → Runtimes.",
            Tool::Ghostscript => "Install Ghostscript (Windows: winget install ArtifexSoftware.GhostScript) or set its path in Settings → Runtimes.",
            Tool::Tesseract => "Install Tesseract OCR (Windows: winget install UB-Mannheim.TesseractOCR, include the language packs you need) or set its path in Settings → Runtimes.",
        }
    }
}

/// Configured path wins; then PATH; then common Windows install folders.
pub fn find(tool: Tool, configured: Option<&str>) -> Option<String> {
    if let Some(p) = configured.filter(|p| !p.is_empty()) {
        if Path::new(p).is_file() {
            return Some(p.to_string());
        }
    }
    for c in tool.candidates() {
        if let Some(p) = which(c) {
            return Some(p);
        }
    }
    if cfg!(windows) {
        let roots = [r"C:\Program Files\Tesseract-OCR", r"C:\Program Files\qpdf\bin"];
        for r in roots {
            for c in tool.candidates() {
                let p = Path::new(r).join(format!("{c}.exe"));
                if p.is_file() {
                    return Some(p.to_string_lossy().to_string());
                }
            }
        }
        if tool == Tool::Ghostscript {
            if let Ok(rd) = std::fs::read_dir(r"C:\Program Files\gs") {
                for e in rd.filter_map(|e| e.ok()) {
                    let p = e.path().join("bin").join("gswin64c.exe");
                    if p.is_file() {
                        return Some(p.to_string_lossy().to_string());
                    }
                }
            }
        }
    }
    None
}

pub fn require(tool: Tool, configured: Option<&str>) -> AppResult<String> {
    find(tool, configured).ok_or_else(|| AppError::Unavailable(format!("{} was not found. {}", tool.label(), tool.install_hint())))
}

/// Run a binary, returning combined stdout+stderr on success.
pub async fn run(binary: &str, args: &[String], timeout: Duration) -> AppResult<String> {
    let mut cmd = Command::new(binary);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let child = cmd.spawn().map_err(|e| AppError::msg(format!("Could not start {binary}: {e}")))?;
    let out = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| AppError::msg(format!("{binary} timed out after {}s", timeout.as_secs())))??;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    if out.status.success() {
        Ok(text)
    } else {
        // qpdf exits 3 for "succeeded with warnings".
        if out.status.code() == Some(3) {
            return Ok(text);
        }
        Err(AppError::msg(format!("{binary} failed ({}): {}", out.status, text.trim().chars().take(600).collect::<String>())))
    }
}

// ------------------------------------------------------------------ opening links

/// Only plain web and mail links are handed to the operating system. Anything else (file:, javascript:, custom schemes) is refused.
pub fn is_safe_external_url(url: &str) -> bool {
    let u = url.trim();
    if u.len() > 2048 || u.chars().any(|c| c.is_control() || c == ' ') {
        return false;
    }
    let lower = u.to_ascii_lowercase();
    ["https://", "http://", "mailto:"].iter().any(|p| lower.starts_with(p) && lower.len() > p.len())
}

/// Open a link in the default browser or mail app.
pub fn open_url(url: &str) -> Result<(), String> {
    if !is_safe_external_url(url) {
        return Err("Vellum only opens http, https and mailto links.".into());
    }
    let url = url.trim();
    #[cfg(target_os = "windows")]
    let status = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]).status();
    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("open").arg(url).status();
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let status = std::process::Command::new("xdg-open").arg(url).status();
    match status {
        Ok(s) if s.success() => Ok(()),
        Ok(_) => Err("The system could not open that link.".into()),
        Err(e) => Err(format!("Could not open the link: {e}")),
    }
}

#[cfg(test)]
mod url_tests {
    use super::is_safe_external_url;

    #[test]
    fn accepts_web_and_mail() {
        assert!(is_safe_external_url("https://example.com/a?b=1"));
        assert!(is_safe_external_url("HTTP://example.com"));
        assert!(is_safe_external_url("mailto:me@example.com"));
    }

    #[test]
    fn refuses_everything_else() {
        for bad in ["file:///C:/Windows/system32/calc.exe", "javascript:alert(1)", "calc.exe", "https://", "https://a b", "ms-msdt:/id x", "https://a\nb", ""] {
            assert!(!is_safe_external_url(bad), "{bad}");
        }
    }
}
