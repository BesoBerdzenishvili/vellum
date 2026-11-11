//! Saved chats. One JSON file per chat in `<data dir>/chats/`, written atomically.
//!
//! A chat belongs to the app, not to a PDF: nothing is ever written into the user's documents.
//! The files a chat can read are listed in `context` as references (path and name), never as copies.
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use serde::de::IgnoredAny;
use serde_json::Value;
use std::path::{Path, PathBuf};

const DAY_MS: u64 = 86_400_000;

/// One thing the chat is allowed to read.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ContextItem {
    pub id: String,
    /// "document" (a PDF), "file" (text), "image" or "folder".
    pub kind: String,
    pub path: String,
    pub name: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ChatRecord {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub created_ms: u64,
    #[serde(default)]
    pub updated_ms: u64,
    /// Pinned chats are never removed by auto-delete.
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub context: Vec<ContextItem>,
    /// What the chat panel shows.
    #[serde(default)]
    pub messages: Vec<Value>,
    /// What the model was sent (OpenAI-style, without images).
    #[serde(default)]
    pub history: Vec<Value>,
}

/// A chat without its messages, for the list.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatMeta {
    pub id: String,
    pub title: String,
    pub created_ms: u64,
    pub updated_ms: u64,
    pub pinned: bool,
    pub context: Vec<ContextItem>,
    pub message_count: usize,
}

/// Reads everything except the messages' content.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Head {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    created_ms: u64,
    #[serde(default)]
    updated_ms: u64,
    #[serde(default)]
    pinned: bool,
    #[serde(default)]
    context: Vec<ContextItem>,
    #[serde(default)]
    messages: Vec<IgnoredAny>,
}

pub fn dir(data_dir: &Path) -> PathBuf {
    data_dir.join("chats")
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Ids become file names, so only letters, digits, `-` and `_` are allowed.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn file_for(dir: &Path, id: &str) -> AppResult<PathBuf> {
    if !valid_id(id) {
        return Err(AppError::msg("That chat id is not valid."));
    }
    Ok(dir.join(format!("{id}.json")))
}

pub fn save(dir: &Path, rec: &ChatRecord) -> AppResult<()> {
    let path = file_for(dir, &rec.id)?;
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(format!("{}.json.tmp", rec.id));
    std::fs::write(&tmp, serde_json::to_vec(rec)?)?;
    std::fs::rename(tmp, path)?;
    Ok(())
}

pub fn load(dir: &Path, id: &str) -> AppResult<ChatRecord> {
    let path = file_for(dir, id)?;
    let text = std::fs::read_to_string(&path).map_err(|_| AppError::msg("This chat is no longer saved."))?;
    Ok(serde_json::from_str(&text)?)
}

/// Newest first. Files that cannot be read are skipped.
pub fn list(dir: &Path) -> Vec<ChatMeta> {
    let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
    let mut out: Vec<ChatMeta> = rd
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().and_then(|x| x.to_str()) == Some("json"))
        .filter_map(|e| std::fs::read_to_string(e.path()).ok())
        .filter_map(|s| serde_json::from_str::<Head>(&s).ok())
        .filter(|h| valid_id(&h.id))
        .map(|h| ChatMeta {
            id: h.id,
            title: h.title,
            created_ms: h.created_ms,
            updated_ms: h.updated_ms,
            pinned: h.pinned,
            context: h.context,
            message_count: h.messages.len(),
        })
        .collect();
    out.sort_by(|a, b| b.updated_ms.cmp(&a.updated_ms));
    out
}

/// Removes the given chats. Returns how many files were deleted.
pub fn delete(dir: &Path, ids: &[String]) -> usize {
    ids.iter().filter_map(|id| file_for(dir, id).ok()).filter(|p| std::fs::remove_file(p).is_ok()).count()
}

pub fn delete_all(dir: &Path) -> usize {
    let ids: Vec<String> = list(dir).into_iter().map(|m| m.id).collect();
    delete(dir, &ids)
}

/// Ids of unpinned chats that were last used more than `days` days before `now`. `days == 0` means never.
pub fn older_ids(dir: &Path, days: u32, now: u64) -> Vec<String> {
    if days == 0 {
        return vec![];
    }
    let cutoff = now.saturating_sub(days as u64 * DAY_MS);
    list(dir).into_iter().filter(|m| !m.pinned && m.updated_ms < cutoff).map(|m| m.id).collect()
}

pub fn prune(dir: &Path, days: u32, now: u64) -> usize {
    delete(dir, &older_ids(dir, days, now))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tmp() -> PathBuf {
        std::env::temp_dir().join(format!("vellum-chats-{}", uuid::Uuid::new_v4()))
    }

    fn rec(id: &str, updated_ms: u64, pinned: bool) -> ChatRecord {
        ChatRecord {
            id: id.into(),
            title: format!("Chat {id}"),
            created_ms: updated_ms,
            updated_ms,
            pinned,
            context: vec![ContextItem { id: "c1".into(), kind: "document".into(), path: "C:/a.pdf".into(), name: "a.pdf".into() }],
            messages: vec![json!({ "id": "m1", "role": "user", "text": "hi" }), json!({ "id": "m2", "role": "assistant", "text": "hello" })],
            history: vec![json!({ "role": "user", "content": "hi" })],
        }
    }

    #[test]
    fn ids_cannot_escape_the_folder() {
        assert!(valid_id("c-1_ab"));
        assert!(!valid_id(""));
        assert!(!valid_id("../x"));
        assert!(!valid_id("a/b"));
        assert!(!valid_id("a\\b"));
        let d = tmp();
        assert!(load(&d, "../settings").is_err());
        assert_eq!(delete(&d, &["../x".to_string()]), 0);
    }

    #[test]
    fn save_load_list_delete() {
        let d = tmp();
        save(&d, &rec("one", 1_000, false)).unwrap();
        save(&d, &rec("two", 2_000, true)).unwrap();
        let back = load(&d, "one").unwrap();
        assert_eq!(back.messages.len(), 2);
        assert_eq!(back.context[0].name, "a.pdf");

        let l = list(&d);
        assert_eq!(l.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), vec!["two", "one"], "newest first");
        assert_eq!(l[0].message_count, 2);
        assert!(l[0].pinned);

        assert_eq!(delete(&d, &["one".to_string()]), 1);
        assert_eq!(list(&d).len(), 1);
        assert_eq!(delete_all(&d), 1);
        assert!(list(&d).is_empty());
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn saving_again_replaces_the_chat() {
        let d = tmp();
        let mut r = rec("one", 1_000, false);
        save(&d, &r).unwrap();
        r.title = "Renamed".into();
        r.updated_ms = 5_000;
        save(&d, &r).unwrap();
        assert_eq!(list(&d).len(), 1);
        assert_eq!(load(&d, "one").unwrap().title, "Renamed");
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn auto_delete_skips_pinned_recent_and_never() {
        let d = tmp();
        let now = 100 * DAY_MS;
        save(&d, &rec("old", now - 40 * DAY_MS, false)).unwrap();
        save(&d, &rec("old-pinned", now - 90 * DAY_MS, true)).unwrap();
        save(&d, &rec("recent", now - 2 * DAY_MS, false)).unwrap();

        assert!(older_ids(&d, 0, now).is_empty(), "0 means keep forever");
        assert_eq!(prune(&d, 0, now), 0);
        assert_eq!(older_ids(&d, 30, now), vec!["old".to_string()]);
        assert_eq!(prune(&d, 30, now), 1);
        let left: Vec<String> = list(&d).into_iter().map(|m| m.id).collect();
        assert!(left.contains(&"old-pinned".to_string()) && left.contains(&"recent".to_string()) && !left.contains(&"old".to_string()));
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn a_damaged_file_does_not_hide_the_rest() {
        let d = tmp();
        save(&d, &rec("good", 1, false)).unwrap();
        std::fs::write(d.join("broken.json"), "{ not json").unwrap();
        assert_eq!(list(&d).len(), 1);
        let _ = std::fs::remove_dir_all(d);
    }
}
