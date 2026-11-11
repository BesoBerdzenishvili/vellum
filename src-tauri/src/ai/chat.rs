//! Streaming chat and the agent loop (Talk / Act / Hybrid).
//!
//!  - Talk:   no tools are offered. The model can only answer.
//!  - Act:    tools are offered and the prompt says "do what was asked, then confirm briefly".
//!  - Hybrid: tools are offered and the model decides whether to answer, act, or both in one turn.
//!
//! The loop streams one model turn, runs any tool calls (backend or via the webview), feeds the
//! results back, and repeats until the model stops calling tools or `max_steps` is reached.
use super::resolve::Endpoint;
use crate::error::{AppError, AppResult};
use crate::events::{names, Emitter};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Talk,
    Act,
    Hybrid,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DocContext {
    pub name: Option<String>,
    pub page_count: Option<u32>,
    pub current_page: Option<u32>,
    pub selection: Option<String>,
    pub path: Option<String>,
    /// Names of the files and folders the user attached to this chat (read-only).
    #[serde(default)]
    pub attached: Vec<String>,
}

pub trait ToolExecutor: Send + Sync {
    fn execute<'a>(&'a self, name: &'a str, args: Value) -> Pin<Box<dyn Future<Output = AppResult<Value>> + Send + 'a>>;
}

pub struct AgentRun<'a> {
    pub run_id: String,
    pub endpoint: Endpoint,
    pub mode: Mode,
    pub messages: Vec<Value>,
    pub cancel: Arc<AtomicBool>,
    pub emitter: Arc<dyn Emitter>,
    pub executor: &'a dyn ToolExecutor,
    pub max_steps: usize,
}

pub fn system_prompt(mode: Mode, doc: &DocContext) -> String {
    let mut s = String::from(
        "You are Vellum's assistant, built into a PDF workbench. You run on the user's own computer.\n\
         Answer in the language the user writes in. Be direct and brief.\n\
         When you state something from the open document, cite the page like [p. 12]. For another attached file cite it with its name, like [report.pdf p. 12], or [notes.txt] when the file has no pages. If the files do not say, say so; do not guess.\n\
         Never claim an action succeeded unless a tool result says so. If a tool fails, tell the user what failed and what would fix it.\n\
         Every tool that produces a file writes a NEW file and leaves the original untouched; say where the new file is.\n",
    );
    match mode {
        Mode::Talk => s.push_str("\nMODE: talk. You have no tools. Answer questions and explain. If the user asks you to change or produce a file, tell them to switch to Act or Hybrid mode.\n"),
        Mode::Act => s.push_str(
            "\nMODE: act. The user is giving you commands. Carry them out with tools, then confirm in one short sentence. \
             Do not chat or explain unless something failed. If the request is ambiguous in a way that changes the result, ask one short question first.\n",
        ),
        Mode::Hybrid => s.push_str(
            "\nMODE: hybrid. Decide from the request: answer questions in text, use tools for commands, and do both when the user asks for both. \
             Prefer search_document before answering questions about the document.\n",
        ),
    }
    if let Some(n) = &doc.name {
        s.push_str(&format!("\nOpen document: {n}"));
        if let Some(c) = doc.page_count {
            s.push_str(&format!(" ({c} pages)"));
        }
        if let Some(p) = doc.current_page {
            s.push_str(&format!(", the user is viewing page {p}"));
        }
        s.push('\n');
    } else {
        s.push_str("\nNo document is open.\n");
    }
    if !doc.attached.is_empty() {
        s.push_str(&format!(
            "\nFiles the user attached to this chat (read-only, you can search them with search_document): {}\n",
            doc.attached.join(", ")
        ));
    }
    if let Some(sel) = doc.selection.as_ref().filter(|t| !t.trim().is_empty()) {
        let clipped: String = sel.chars().take(4000).collect();
        s.push_str(&format!("\nThe user has selected this text:\n\"\"\"\n{clipped}\n\"\"\"\n"));
    }
    s
}

#[derive(Debug, Clone)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub arguments: String,
}

/// Run the agent. Returns the assistant/tool messages produced (to append to the conversation).
pub async fn run(run: AgentRun<'_>) -> AppResult<Vec<Value>> {
    let tools = if run.mode == Mode::Talk { None } else { Some(crate::tools::openai_tools()) };
    let mut messages = run.messages.clone();
    let start = messages.len();
    let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(10)).build()?;

    for _step in 0..run.max_steps.max(1) {
        if run.cancel.load(Ordering::Relaxed) {
            return Err(AppError::Cancelled);
        }
        let (text, calls) = stream_once(&client, &run, &messages, tools.as_ref()).await?;
        if calls.is_empty() {
            messages.push(json!({ "role": "assistant", "content": text }));
            break;
        }
        messages.push(json!({
            "role": "assistant",
            "content": if text.is_empty() { Value::Null } else { Value::String(text) },
            "tool_calls": calls.iter().map(|c| json!({ "id": c.id, "type": "function", "function": { "name": c.name, "arguments": c.arguments } })).collect::<Vec<_>>(),
        }));
        for c in calls {
            if run.cancel.load(Ordering::Relaxed) {
                return Err(AppError::Cancelled);
            }
            let args: Value = if c.arguments.trim().is_empty() { json!({}) } else { serde_json::from_str(&c.arguments).unwrap_or(Value::Null) };
            run.emitter.emit(names::AI_TOOL, json!({ "runId": run.run_id, "callId": c.id, "name": c.name, "args": args, "status": "running" }));
            let result = if args.is_null() {
                Err(AppError::msg("Tool arguments were not valid JSON. Call the tool again with a valid JSON object."))
            } else {
                run.executor.execute(&c.name, args.clone()).await
            };
            let (content, status) = match &result {
                Ok(v) => (v.to_string(), "done"),
                Err(e) => (json!({ "ok": false, "error": e.to_string() }).to_string(), "error"),
            };
            run.emitter.emit(
                names::AI_TOOL,
                json!({ "runId": run.run_id, "callId": c.id, "name": c.name, "args": args, "status": status,
                        "result": result.as_ref().ok(), "error": result.as_ref().err().map(|e| e.to_string()) }),
            );
            messages.push(json!({ "role": "tool", "tool_call_id": c.id, "content": clip(&content, 12_000) }));
        }
    }
    Ok(messages.split_off(start))
}

/// One answer from the model with no tools and no streaming. Used for small jobs such as tidying an outline.
pub async fn complete(endpoint: &Endpoint, system: &str, prompt: &str) -> AppResult<String> {
    let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(10)).timeout(Duration::from_secs(300)).build()?;
    let body = json!({
        "model": endpoint.model,
        "messages": [{ "role": "system", "content": system }, { "role": "user", "content": prompt }],
        "stream": false,
        "temperature": 0.1,
    });
    let mut req = client.post(format!("{}/chat/completions", endpoint.base_url.trim_end_matches('/'))).json(&body);
    if let Some(k) = &endpoint.api_key {
        req = req.bearer_auth(k);
    }
    let resp = req.send().await.map_err(|e| AppError::msg(format!("Could not reach the model server: {e}. Is it running?")))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| AppError::msg(format!("The model server stopped answering: {e}.")))?;
    if !status.is_success() {
        return Err(AppError::msg(format!("Model server returned {status}: {}.", clip(text.trim(), 300))));
    }
    let v: Value = serde_json::from_str(&text).map_err(|_| AppError::msg("The model server sent an answer Vellum could not read."))?;
    reply_text(&v).ok_or_else(|| AppError::msg("The model sent an empty answer. Try again, or pick another model."))
}

/// The text of a non-streaming chat completion, or None when it is missing or blank.
pub fn reply_text(v: &Value) -> Option<String> {
    let t = v["choices"][0]["message"]["content"].as_str()?.trim();
    if t.is_empty() { None } else { Some(t.to_string()) }
}

fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        let head: String = s.chars().take(max).collect();
        format!("{head}… [truncated]")
    }
}

async fn stream_once(client: &reqwest::Client, run: &AgentRun<'_>, messages: &[Value], tools: Option<&Value>) -> AppResult<(String, Vec<ToolCall>)> {
    let mut body = json!({
        "model": run.endpoint.model,
        "messages": messages,
        "stream": true,
        "temperature": if run.mode == Mode::Act { 0.1 } else { 0.5 },
    });
    if let Some(t) = tools {
        body["tools"] = t.clone();
    }
    let mut req = client.post(format!("{}/chat/completions", run.endpoint.base_url.trim_end_matches('/'))).json(&body);
    if let Some(k) = &run.endpoint.api_key {
        req = req.bearer_auth(k);
    }
    let resp = req.send().await.map_err(|e| AppError::msg(format!("Could not reach the model server: {e}. Is it running?")))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        let hint = if tools.is_some() && (text.to_lowercase().contains("tool") || status.as_u16() == 400) {
            " This model may not support tool calling. Pick another model, or switch to Talk mode."
        } else {
            ""
        };
        return Err(AppError::msg(format!("Model server returned {status}: {}.{hint}", clip(text.trim(), 300))));
    }

    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = vec![];
    let mut text = String::new();
    let mut calls: BTreeMap<u64, ToolCall> = BTreeMap::new();
    'outer: while let Some(chunk) = stream.next().await {
        if run.cancel.load(Ordering::Relaxed) {
            return Err(AppError::Cancelled);
        }
        buf.extend_from_slice(&chunk?);
        while let Some(nl) = buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = buf.drain(..=nl).collect();
            let line = String::from_utf8_lossy(&line);
            let Some(data) = line.trim().strip_prefix("data:") else { continue };
            let data = data.trim();
            if data == "[DONE]" {
                break 'outer;
            }
            let Ok(v) = serde_json::from_str::<Value>(data) else { continue };
            if let Some(err) = v["error"]["message"].as_str() {
                return Err(AppError::msg(format!("Model error: {err}")));
            }
            let delta = &v["choices"][0]["delta"];
            if let Some(t) = delta["content"].as_str().filter(|t| !t.is_empty()) {
                text.push_str(t);
                run.emitter.emit(names::AI_DELTA, json!({ "runId": run.run_id, "kind": "text", "text": t }));
            }
            if let Some(t) = delta["reasoning_content"].as_str().or_else(|| delta["reasoning"].as_str()).filter(|t| !t.is_empty()) {
                run.emitter.emit(names::AI_DELTA, json!({ "runId": run.run_id, "kind": "thinking", "text": t }));
            }
            if let Some(tcs) = delta["tool_calls"].as_array() {
                for tc in tcs {
                    let idx = tc["index"].as_u64().unwrap_or(0);
                    let e = calls.entry(idx).or_insert_with(|| ToolCall { id: String::new(), name: String::new(), arguments: String::new() });
                    if let Some(id) = tc["id"].as_str().filter(|s| !s.is_empty()) {
                        e.id = id.to_string();
                    }
                    if let Some(n) = tc["function"]["name"].as_str() {
                        e.name.push_str(n);
                    }
                    if let Some(a) = tc["function"]["arguments"].as_str() {
                        e.arguments.push_str(a);
                    }
                }
            }
        }
    }

    let mut calls: Vec<ToolCall> = calls.into_values().filter(|c| !c.name.is_empty()).collect();
    if calls.is_empty() && tools.is_some() {
        // Some servers do not parse the model's tool-call template and leave it in the text.
        let (clean, parsed) = extract_text_tool_calls(&text);
        if !parsed.is_empty() {
            run.emitter.emit(names::AI_DELTA, json!({ "runId": run.run_id, "kind": "replace", "text": clean }));
            text = clean;
            calls = parsed;
        }
    }
    for (i, c) in calls.iter_mut().enumerate() {
        if c.id.is_empty() {
            c.id = format!("call_{}_{}", run.run_id, i);
        }
    }
    Ok((text, calls))
}

/// Parse Hermes-style `<tool_call>{"name": ..., "arguments": {...}}</tool_call>` blocks.
pub fn extract_text_tool_calls(text: &str) -> (String, Vec<ToolCall>) {
    let (open, close) = ("<tool_call>", "</tool_call>");
    let mut clean = String::new();
    let mut calls = vec![];
    let mut rest = text;
    while let Some(i) = rest.find(open) {
        clean.push_str(&rest[..i]);
        let after = &rest[i + open.len()..];
        let Some(j) = after.find(close) else {
            rest = "";
            break;
        };
        if let Ok(v) = serde_json::from_str::<Value>(after[..j].trim()) {
            if let Some(name) = v["name"].as_str() {
                let args = if v["arguments"].is_string() { v["arguments"].as_str().unwrap().to_string() } else { v["arguments"].to_string() };
                calls.push(ToolCall { id: String::new(), name: name.to_string(), arguments: if args == "null" { "{}".into() } else { args } });
            }
        }
        rest = &after[j + close.len()..];
    }
    clean.push_str(rest);
    (clean.trim().to_string(), calls)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::NullEmitter;
    use std::sync::Mutex;

    #[test]
    fn prompt_changes_with_mode_and_names_the_document() {
        let d = DocContext { name: Some("lease.pdf".into()), page_count: Some(12), current_page: Some(3), selection: Some("rent".into()), ..Default::default() };
        assert!(system_prompt(Mode::Talk, &d).contains("no tools"));
        assert!(system_prompt(Mode::Act, &d).contains("one short sentence"));
        let h = system_prompt(Mode::Hybrid, &d);
        assert!(h.contains("lease.pdf (12 pages)") && h.contains("page 3") && h.contains("rent"));
        assert!(system_prompt(Mode::Talk, &DocContext::default()).contains("No document is open"));
        let with_files = DocContext { attached: vec!["lease.pdf".into(), "notes/ (folder)".into()], ..Default::default() };
        let p = system_prompt(Mode::Hybrid, &with_files);
        assert!(p.contains("lease.pdf, notes/ (folder)") && p.contains("read-only"));
        assert!(!system_prompt(Mode::Hybrid, &DocContext::default()).contains("attached to this chat"));
    }

    #[test]
    fn parses_text_tool_calls() {
        let (clean, calls) = extract_text_tool_calls("Sure.<tool_call>{\"name\":\"go_to_page\",\"arguments\":{\"page\":4}}</tool_call>");
        assert_eq!(clean, "Sure.");
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].name, "go_to_page");
        assert_eq!(serde_json::from_str::<Value>(&calls[0].arguments).unwrap()["page"], 4);
    }

    struct Recorder(Mutex<Vec<String>>);
    impl ToolExecutor for Recorder {
        fn execute<'a>(&'a self, name: &'a str, _args: Value) -> Pin<Box<dyn Future<Output = AppResult<Value>> + Send + 'a>> {
            Box::pin(async move {
                self.0.lock().unwrap().push(name.to_string());
                Ok(json!({ "ok": true }))
            })
        }
    }

    /// A tiny OpenAI-compatible server: first reply is a tool call, second is the final text.
    async fn fake_server() -> (String, Arc<Mutex<Vec<String>>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let bodies: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(vec![]));
        let seen = bodies.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let mut turn = 0;
            loop {
                let Ok((mut sock, _)) = listener.accept().await else { return };
                let mut buf = vec![0u8; 65536];
                let mut total = 0;
                // read headers + body (small requests)
                loop {
                    let n = sock.read(&mut buf[total..]).await.unwrap_or(0);
                    total += n;
                    let s = String::from_utf8_lossy(&buf[..total]).to_string();
                    if let Some(h) = s.find("\r\n\r\n") {
                        let len: usize = s[..h].lines().find_map(|l| l.to_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse().unwrap())).unwrap_or(0);
                        if total >= h + 4 + len {
                            seen.lock().unwrap().push(s[h + 4..].to_string());
                            break;
                        }
                    }
                    if n == 0 {
                        break;
                    }
                }
                let body = if turn == 0 {
                    "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"c1\",\"function\":{\"name\":\"go_to_p\",\"arguments\":\"\"}}]}}]}\n\n\
                     data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"name\":\"age\",\"arguments\":\"{\\\"page\\\":\"}}]}}]}\n\n\
                     data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"7}\"}}]}}]}\n\n\
                     data: [DONE]\n\n"
                } else {
                    "data: {\"choices\":[{\"delta\":{\"content\":\"Went to \"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"page 7.\"}}]}\n\ndata: [DONE]\n\n"
                };
                turn += 1;
                let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.shutdown().await;
            }
        });
        (format!("http://{addr}/v1"), bodies)
    }

    #[tokio::test]
    async fn agent_loop_streams_calls_tool_and_finishes() {
        let (base, bodies) = fake_server().await;
        let rec = Recorder(Mutex::new(vec![]));
        let out = run(AgentRun {
            run_id: "r1".into(),
            endpoint: Endpoint { base_url: base, api_key: None, model: "m".into() },
            mode: Mode::Hybrid,
            messages: vec![json!({ "role": "user", "content": "go to page 7" })],
            cancel: Arc::new(AtomicBool::new(false)),
            emitter: Arc::new(NullEmitter),
            executor: &rec,
            max_steps: 4,
        })
        .await
        .unwrap();
        assert_eq!(*rec.0.lock().unwrap(), vec!["go_to_page"]);
        assert_eq!(out.len(), 3); // assistant(tool_calls), tool, assistant(text)
        assert_eq!(out[0]["tool_calls"][0]["function"]["arguments"], "{\"page\":7}");
        assert_eq!(out[2]["content"], "Went to page 7.");
        let sent = bodies.lock().unwrap();
        assert_eq!(sent.len(), 2);
        assert!(sent[0].contains("\"tools\"") && sent[0].contains("go_to_page"), "hybrid mode must offer tools");
        // the second request carries the tool result back to the model
        assert!(sent[1].contains("\"role\":\"tool\"") && sent[1].contains("c1"));
    }

    #[tokio::test]
    async fn talk_mode_offers_no_tools() {
        let (base, bodies) = fake_server().await;
        // The fake answers the first request with a tool call; in talk mode the loop must still not have offered tools.
        let rec = Recorder(Mutex::new(vec![]));
        let _ = run(AgentRun {
            run_id: "r2".into(),
            endpoint: Endpoint { base_url: base, api_key: None, model: "m".into() },
            mode: Mode::Talk,
            messages: vec![json!({ "role": "user", "content": "hi" })],
            cancel: Arc::new(AtomicBool::new(false)),
            emitter: Arc::new(NullEmitter),
            executor: &rec,
            max_steps: 1,
        })
        .await;
        let sent = bodies.lock().unwrap();
        assert!(!sent[0].contains("\"tools\""), "talk mode must not send a tools array");
    }
}

#[cfg(test)]
mod complete_tests {
    use super::*;

    #[test]
    fn reads_the_reply_text() {
        let v = json!({ "choices": [{ "message": { "role": "assistant", "content": "  [1,2]  " } }] });
        assert_eq!(reply_text(&v).as_deref(), Some("[1,2]"));
    }

    #[test]
    fn blank_or_missing_replies_are_none() {
        assert!(reply_text(&json!({ "choices": [{ "message": { "content": "   " } }] })).is_none());
        assert!(reply_text(&json!({ "choices": [] })).is_none());
        assert!(reply_text(&json!({ "choices": [{ "message": { "content": null } }] })).is_none());
    }
}
