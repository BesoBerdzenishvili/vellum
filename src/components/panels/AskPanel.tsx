import { useEffect, useMemo, useRef, useState } from "react";
import { basename } from "../../lib/bridge";
import { citeTarget, contextSummary, splitCites } from "../../lib/chats";
import type { ChatMessage, Mode, ToolCallView } from "../../lib/types";
import { useApp } from "../../store/app";
import {
  citeFiles,
  newChat,
  sendMessage,
  stopMessage,
  useChat,
} from "../../store/chat";
import { Icon } from "../Icon";
import { modeHint } from "../ModeSwitch";
import { ChatList } from "./ChatList";
import { ContextBar } from "./ContextBar";

const EXAMPLES: Record<Mode, string[]> = {
  talk: [
    "Summarise this document in five points",
    "What are the deadlines mentioned, and on which pages?",
    "Explain the selected paragraph in plain words",
  ],
  act: [
    "Remove metadata and hidden data",
    "Highlight every date in yellow",
    "Split this document every 10 pages",
  ],
  hybrid: [
    "Find all email addresses and mark them for redaction",
    "What does the contract say about termination? Highlight it",
    "Compress this file and tell me how much smaller it got",
  ],
};

const TOOL_LABEL: Record<string, string> = {
  search_document: "Searched the documents",
  list_files: "Listed files",
  read_file: "Read a file",
  find_text: "Searched for text",
  get_page_text: "Read a page",
  go_to_page: "Went to a page",
  highlight_matches: "Highlighted text",
  add_note: "Added a note",
  fill_form_field: "Filled a form field",
  mark_redactions: "Marked text for redaction",
  apply_redactions: "Applied redactions",
  ocr_document: "Cleaned and read scanned pages",
  export_document: "Exported text",
  read_aloud: "Started reading aloud",
  sanitize_document: "Removed hidden data",
  optimize_document: "Optimised the file",
  linearize_document: "Prepared for web viewing",
  convert_to_pdfa: "Converted to PDF/A",
  merge_documents: "Merged documents",
  split_document: "Split the document",
  extract_pages: "Extracted pages",
  rotate_pages: "Rotated pages",
  delete_pages: "Deleted pages",
  compare_documents: "Compared documents",
  get_document_info: "Read document details",
};

const FS_DEFAULT = 13,
  FS_MIN = 10,
  FS_MAX = 24,
  FS_KEY = "vellum.chatFontSize";

function loadFontSize(): number {
  try {
    const n = Number(localStorage.getItem(FS_KEY));
    return Number.isFinite(n) && n >= FS_MIN && n <= FS_MAX ? n : FS_DEFAULT;
  } catch {
    return FS_DEFAULT;
  }
}

export function AskPanel() {
  const messages = useChat((s) => s.messages);
  const busy = useChat((s) => s.runId !== null);
  const status = useChat((s) => s.status);
  const attach = useChat((s) => s.attachPage);
  const setAttach = useChat((s) => s.setAttachPage);
  const view = useChat((s) => s.view);
  const setView = useChat((s) => s.setView);
  const title = useChat((s) => s.title);
  const context = useChat((s) => s.context);
  const savedCount = useChat((s) => s.chats.length);
  const mode = useApp((s) => s.mode);
  const doc = useApp((s) => s.doc);
  const selection = useApp((s) => s.selection);
  const settings = useApp((s) => s.settings);
  const models = useApp((s) => s.models);
  const setRightTab = useApp((s) => s.setRightTab);
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const [fs, setFs] = useState(loadFontSize);
  const changeFs = (next: number) => {
    const v = Math.min(FS_MAX, Math.max(FS_MIN, next));
    setFs(v);
    try {
      localStorage.setItem(FS_KEY, String(v));
    } catch {
      /* ignore */
    }
  };

  const activeId = settings?.active.llm ?? null;
  const active = models?.models.find((m) => m.id === activeId);
  const vision = active?.vision ?? false;

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages]);

  const submit = () => {
    const t = text.trim();
    if (!t || busy) return;
    setText("");
    void sendMessage(t);
  };

  return (
    <div className="ask">
      <div className="panel-head">
        <div className="grow">
          <div className="panel-title">
            {mode === "talk" ? "Talk" : mode === "act" ? "Act" : "Hybrid"}
          </div>
          <div className="muted small">
            {view === "list"
              ? "Every chat, across all documents"
              : title || modeHint(mode)}
          </div>
        </div>
        <div className="head-actions">
          <div className="fs-ctl" role="group" aria-label="Message text size">
            <button
              className="btn-text"
              title="Smaller text"
              aria-label="Smaller text"
              disabled={fs <= FS_MIN}
              onClick={() => changeFs(fs - 1)}
            >
              −
            </button>
            <button
              className="btn-text fs-val"
              title="Reset text size"
              aria-label={`Text size ${fs}. Reset`}
              disabled={fs === FS_DEFAULT}
              onClick={() => changeFs(FS_DEFAULT)}
            >
              {fs}
            </button>
            <button
              className="btn-text"
              title="Larger text"
              aria-label="Larger text"
              disabled={fs >= FS_MAX}
              onClick={() => changeFs(fs + 1)}
            >
              +
            </button>
          </div>
          <button
            className="btn-text"
            aria-pressed={view === "list"}
            onClick={() => setView(view === "list" ? "chat" : "list")}
          >
            {view === "list"
              ? "Back to chat"
              : `Chats${savedCount ? ` (${savedCount})` : ""}`}
          </button>
          <button
            className="btn-text"
            disabled={busy || (messages.length === 0 && view === "chat")}
            onClick={() => void newChat()}
          >
            New chat
          </button>
        </div>
      </div>

      {view === "list" ? (
        <ChatList />
      ) : (
        <>
          {!activeId && (
            <div className="callout">
              <strong>Choose a model to start.</strong>
              <p>
                Connect Ollama or LM Studio, or point Vellum at a folder of
                models. Everything runs on this computer.
              </p>
              <button
                className="btn primary sm"
                onClick={() => setRightTab("models")}
              >
                Open models
              </button>
            </div>
          )}

          <div
            className="messages"
            aria-live="polite"
            style={{ "--chat-fs": `${fs}px` } as React.CSSProperties}
          >
            {messages.length === 0 && activeId && (
              <div className="examples">
                <div className="muted small">
                  {context.length
                    ? `Ask about ${contextSummary(context)}`
                    : doc
                      ? "Add a file below, then ask about it"
                      : "Open a document or add files, then try"}
                </div>
                {EXAMPLES[mode].map((e) => (
                  <button
                    key={e}
                    className="example"
                    onClick={() => setText(e)}
                  >
                    {e}
                  </button>
                ))}
              </div>
            )}
            {messages.map((m) => (
              <Message key={m.id} m={m} />
            ))}
            <div ref={end} />
          </div>

          {status && <div className="status-line">{status}</div>}

          <div className="composer">
            <ContextBar />
            {(selection || (vision && doc)) && (
              <div className="composer-ctx">
                {selection && (
                  <span className="chip">
                    Selection included · {selection.length} characters
                  </span>
                )}
                {vision && doc && (
                  <label className="chip check">
                    <input
                      type="checkbox"
                      checked={attach}
                      onChange={(e) => setAttach(e.target.checked)}
                    />{" "}
                    Send this page as an image
                  </label>
                )}
              </div>
            )}
            <textarea
              value={text}
              rows={2}
              placeholder={
                mode === "act"
                  ? "Tell it what to do"
                  : mode === "talk"
                    ? "Ask a question"
                    : "Ask or tell"
              }
              aria-label="Message"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            {busy ? (
              <button className="btn" onClick={() => void stopMessage()}>
                <Icon name="stop" size={14} /> Stop
              </button>
            ) : (
              <button
                className="btn primary"
                disabled={!text.trim() || !activeId}
                onClick={submit}
              >
                <Icon name="send" size={14} /> Send
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Message({ m }: { m: ChatMessage }) {
  return (
    <div className={`msg ${m.role}`}>
      {m.role === "user" ? (
        <div className="bubble">{m.text}</div>
      ) : (
        <>
          {m.thinking && (
            <details className="thinking">
              <summary>Reasoning</summary>
              <pre>{m.thinking}</pre>
            </details>
          )}
          {(m.tools ?? []).map((t) => (
            <ToolChip key={t.callId} t={t} />
          ))}
          {m.text && (
            <div className="answer">
              <Cited text={m.text} />
            </div>
          )}
          {m.pending && !m.text && !m.tools?.length && (
            <div className="working" aria-label="Working">
              <i />
              <i />
              <i />
            </div>
          )}
          {m.error && <div className="err">{m.error}</div>}
        </>
      )}
    </div>
  );
}

/** Turns [p. 12], [p. 3-5] and [report.pdf p. 12] into links that jump to the page, opening the file first when it is another one. */
function Cited({ text }: { text: string }) {
  const goto = useApp((s) => s.gotoSource);
  const context = useChat((s) => s.context);
  const segs = useMemo(() => splitCites(text), [text]);

  const jump = async (file: string | null, page: number | null) => {
    if (!file) {
      if (page) goto(page);
      return;
    }
    const path = citeTarget(file, context, citeFiles());
    if (!path || !path.toLowerCase().endsWith(".pdf")) return;
    if (useApp.getState().doc?.path !== path) {
      await useApp.getState().open(path);
      if (useApp.getState().doc?.path !== path) return; // you chose not to leave the current document
    }
    if (page) goto(page);
  };

  return (
    <>
      {segs.map((p, i) => {
        if (p.kind === "text") return <span key={i}>{p.text}</span>;
        const clickable =
          p.file === null || p.file.toLowerCase().endsWith(".pdf");
        return clickable ? (
          <button
            key={i}
            className="cite"
            title={p.file ?? undefined}
            onClick={() => void jump(p.file, p.page)}
          >
            {p.raw}
          </button>
        ) : (
          <span
            key={i}
            className="cite static"
            title="A text file has no pages to jump to"
          >
            {p.raw}
          </span>
        );
      })}
    </>
  );
}

function ToolChip({ t }: { t: ToolCallView }) {
  const open = useApp((s) => s.open);
  return (
    <div className={`tool-chip ${t.status}`}>
      <span className="dot" aria-hidden="true" />
      <div className="grow">
        <div>
          {TOOL_LABEL[t.name] ?? t.name.replace(/_/g, " ")}
          {t.status === "running" ? "…" : ""}
        </div>
        {t.message && <div className="muted small">{t.message}</div>}
        {t.error && <div className="err small">{t.error}</div>}
      </div>
      {t.outputPath?.toLowerCase().endsWith(".pdf") && (
        <button
          className="btn-text"
          title={t.outputPath}
          onClick={() => void open(t.outputPath!)}
        >
          Open {basename(t.outputPath)}
        </button>
      )}
    </div>
  );
}
