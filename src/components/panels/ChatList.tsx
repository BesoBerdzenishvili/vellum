import { useMemo, useState } from "react";
import { api } from "../../lib/api";
import { contextSummary, groupByAge, RETENTION_OPTIONS } from "../../lib/chats";
import { confirmDelete } from "../../lib/guard";
import type { ChatMeta } from "../../lib/types";
import { useApp } from "../../store/app";
import { openChat, refreshChats, removeAllChats, removeChats, renameChat, togglePin, useChat } from "../../store/chat";
import { Icon } from "../Icon";

function when(ms: number): string {
  const d = new Date(ms);
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  return ms >= midnight.getTime() ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

/** Every saved chat, across all documents. */
export function ChatList() {
  const chats = useChat((s) => s.chats);
  const current = useChat((s) => s.chatId);
  const busy = useChat((s) => s.runId !== null);
  const days = useApp((s) => s.settings?.chatRetentionDays ?? 0);
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const groups = useMemo(() => {
    const n = q.trim().toLowerCase();
    const list = n ? chats.filter((c) => c.title.toLowerCase().includes(n) || c.context.some((i) => i.name.toLowerCase().includes(n))) : chats;
    return groupByAge(list);
  }, [chats, q]);

  const commit = (id: string) => { const t = draft.trim(); setEditing(null); if (t) void renameChat(id, t); };

  const remove = async (c: ChatMeta) => {
    if (await confirmDelete("this chat", { detail: `“${c.title}”. Your documents are not touched.` })) await removeChats([c.id]);
  };

  const removeEverything = async () => {
    if (await confirmDelete(`all ${chats.length} chat${chats.length === 1 ? "" : "s"}`, { detail: "Pinned chats too. Your documents are not touched." })) await removeAllChats();
  };

  const changeRetention = async (value: number) => {
    const notify = useApp.getState().notify;
    try {
      const n = value > 0 ? await api.chatCountOlder(value) : 0;
      if (n > 0 && !(await confirmDelete(`${n} older chat${n === 1 ? "" : "s"}`, { detail: `Chats not used for more than ${value} days are deleted now, and again each time Vellum starts. Pinned chats stay.` }))) return;
      const r = await api.setChatRetention(value);
      useApp.setState({ settings: r.settings });
      await refreshChats();
      if (r.removed > 0) notify(`Deleted ${r.removed} old chat${r.removed === 1 ? "" : "s"}.`, "ok");
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const options = RETENTION_OPTIONS.some((o) => o.days === days) ? RETENTION_OPTIONS : [...RETENTION_OPTIONS, { days, label: `After ${days} days` }];

  return (
    <div className="chat-list">
      <div className="chat-search">
        <input type="search" value={q} placeholder="Search chats and file names" aria-label="Search chats" onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="chat-scroll">
        {chats.length === 0 && <p className="muted small chat-empty">No saved chats yet. Every conversation is saved here as you go.</p>}
        {chats.length > 0 && groups.length === 0 && <p className="muted small chat-empty">No chat matches “{q}”.</p>}
        {groups.map((g) => (
          <section key={g.label}>
            <h3 className="chat-group">{g.label}</h3>
            <ul>
              {g.items.map((c) => (
                <li key={c.id} className={`chat-row${c.id === current ? " on" : ""}`}>
                  {editing === c.id ? (
                    <input className="chat-rename" autoFocus value={draft} aria-label="Chat name" onChange={(e) => setDraft(e.target.value)} onBlur={() => commit(c.id)}
                      onKeyDown={(e) => { if (e.key === "Enter") commit(c.id); if (e.key === "Escape") setEditing(null); }} />
                  ) : (
                    <button className="chat-open" disabled={busy} onClick={() => void openChat(c.id)} title={busy ? "Wait for the reply to finish" : undefined}>
                      <span className="chat-title">{c.pinned && <Icon name="pin" size={11} />} {c.title}</span>
                      <span className="chat-meta muted small">{when(c.updatedMs)}{c.context.length ? ` · ${contextSummary(c.context)}` : ""}</span>
                    </button>
                  )}
                  <span className="chat-actions">
                    <button className="icon-btn sm" title={c.pinned ? "Unpin" : "Pin: never auto-deleted"} aria-label={c.pinned ? "Unpin chat" : "Pin chat"} onClick={() => void togglePin(c.id)}><Icon name="pin" size={13} /></button>
                    <button className="icon-btn sm" title="Rename" aria-label="Rename chat" onClick={() => { setDraft(c.title); setEditing(c.id); }}><Icon name="edit" size={13} /></button>
                    <button className="icon-btn sm" title="Delete" aria-label="Delete chat" disabled={busy && c.id === current} onClick={() => void remove(c)}><Icon name="trash" size={13} /></button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <div className="chat-foot">
        <label className="field">
          <span>Delete chats automatically</span>
          <select value={days} onChange={(e) => void changeRetention(Number(e.target.value))}>
            {options.map((o) => <option key={o.days} value={o.days}>{o.label}</option>)}
          </select>
        </label>
        <p className="muted small">Counted from the last time a chat was used. Pinned chats stay. Chats are stored only on this computer.</p>
        <button className="btn-text danger" disabled={chats.length === 0} onClick={() => void removeEverything()}>Delete all chats…</button>
      </div>
    </div>
  );
}
