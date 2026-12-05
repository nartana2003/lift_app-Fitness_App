"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Collapsible } from "@/components/Collapsible";
import { loadFeedbackList, readFeedbackCache, writeFeedbackCache, type FeedbackListItem } from "@/lib/feedback/listCache";
import { supabaseBrowser } from "@/lib/supabase/client";
import { supabaseConfigured } from "@/lib/supabase/configured";

// Mirrors MAX_FEEDBACK_CHARS in lib/feedback/submit.ts (server-only, not imported here).
export const FEEDBACK_MAX = 2000;

type Status = FeedbackListItem["status"];
type Item = FeedbackListItem;
type Reply = NonNullable<Item["replies"]>[number];

/**
 * Who the feedback list belongs to: the session user id, "" in local-only mode
 * (no accounts), null when signed out. Reads the stored session, no network.
 */
export async function feedbackUser(): Promise<string | null> {
  if (!supabaseConfigured) return "";
  try {
    const { data } = await supabaseBrowser().auth.getSession();
    return data.session?.user?.id ?? null;
  } catch {
    return null;
  }
}

const SEEN_KEY = "lift.feedbackSeen";

/** Developer comments per issue the user has already seen. */
function readSeen(): Record<string, number> {
  try {
    const v = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, number>) : {};
  } catch {
    return {};
  }
}

const devCount = (i: Item) => (i.replies ?? []).filter((r) => r.from === "developer").length;

const STATUS_LABEL: Record<Status, string> = { open: "Open", fixed: "Fixed", closed: "Closed", unknown: "Status unavailable" };

function errorText(status: number): string {
  if (status === 503) return "Feedback is not set up yet.";
  if (status === 429) return "Too many messages, try again in a minute.";
  if (status === 401) return "Sign in to send feedback.";
  return "Could not send. Check your connection and try again.";
}

/** Profile > Feedback: send a message (it becomes a GitHub issue) and see past ones. */
export function FeedbackForm() {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // Local-only mode knows its user ("") at once, so the saved list is there on the first render.
  const [items, setItems] = useState<Item[]>(() => (supabaseConfigured ? [] : (readFeedbackCache("") ?? [])));
  const user = useRef<Promise<string | null> | null>(null);

  const load = useCallback(async (fresh = false) => {
    user.current ??= feedbackUser();
    const u = await user.current;
    const r = await loadFeedbackList(u ?? "", { fresh });
    // Offline or not signed in: keep what is shown, the form still works.
    if (!r.ok) return;
    setItems(r.items);
    if (u !== null) writeFeedbackCache(u, r.items);
  }, []);

  useEffect(() => {
    void (async () => {
      // The list saved on this device shows straight away; the server copy replaces it when it lands.
      user.current ??= feedbackUser();
      const u = await user.current;
      const cached = u === null ? null : readFeedbackCache(u);
      if (cached) setItems((cur) => (cur.length ? cur : cached));
      await load();
    })();
  }, [load]);

  const send = async () => {
    setSending(true);
    setMsg(null);
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text.trim() }),
      });
      if (res.ok) {
        setText("");
        setMsg({ ok: true, text: "Thanks, your feedback was sent." });
        void load(true);
      } else {
        setMsg({ ok: false, text: errorText(res.status) });
      }
    } catch {
      setMsg({ ok: false, text: errorText(0) });
    } finally {
      setSending(false);
    }
  };

  const length = [...text].length;
  return (
    <>
      <label className="block">
        <span className="block text-xs text-muted">Ideas, bugs or anything else. Your name and email are not shared.</span>
        <textarea
          className="field mt-2 text-sm"
          rows={4}
          maxLength={FEEDBACK_MAX}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setMsg(null);
          }}
          aria-label="Feedback message"
          placeholder="What would make Lift better?"
        />
      </label>
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-muted" aria-live="polite">
          {length} / {FEEDBACK_MAX}
        </span>
        <button type="button" className="btn-primary px-5 py-2" disabled={sending || !text.trim()} onClick={send}>
          {sending ? "Sending..." : "Send"}
        </button>
      </div>
      {msg && (
        <p className={`text-sm ${msg.ok ? "" : "text-muted"}`} role="status">
          {msg.text}
        </p>
      )}

      {items.length > 0 && <FeedbackList items={items} onChanged={() => void load(true)} />}
    </>
  );
}

/** "Your feedback (N)": collapsed, but open when the developer answered something new. */
function FeedbackList({ items, onChanged }: { items: Item[]; onChanged: () => void }) {
  // Only rendered in the browser (the Feedback section opens after load), so storage is read at once.
  const [seen, setSeen] = useState<Record<string, number>>(readSeen);
  const [expanded, setExpanded] = useState<number | null>(null);

  const unseen = (i: Item) => devCount(i) > (seen[i.number] ?? 0);
  const markSeen = (i: Item) => {
    const next = { ...readSeen(), [i.number]: devCount(i) };
    try {
      localStorage.setItem(SEEN_KEY, JSON.stringify(next));
    } catch {
      // storage full or blocked: the badge just shows again
    }
    setSeen(next);
  };
  const toggle = (i: Item) => {
    if (expanded === i.number) return setExpanded(null);
    setExpanded(i.number);
    markSeen(i);
  };

  // ?feedback=open comes from the push. The saved list shows first and the server copy can bring a
  // new answer, so the list opens then too (remounted once, only ever from closed to open).
  const fromPush = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("feedback") === "open";
  const wantOpen = fromPush || items.some(unseen);
  const [autoOpen, setAutoOpen] = useState(wantOpen);
  if (wantOpen && !autoOpen) setAutoOpen(true);
  return (
    <Collapsible key={autoOpen ? "open" : "closed"} title={`Your feedback (${items.length})`} defaultOpen={autoOpen}>
      <ul className="space-y-2" aria-label="Your feedback">
        {items.map((i) => (
          <li key={i.number}>
            <button type="button" className="w-full flex items-center justify-between gap-3 text-left" aria-expanded={expanded === i.number} onClick={() => toggle(i)}>
              <span className="min-w-0">
                <span className="block text-sm truncate">{i.message.split("\n")[0]}</span>
                <span className="block text-xs text-muted">{new Date(i.created_at).toLocaleDateString()}</span>
              </span>
              <span className="flex items-center gap-2 shrink-0">
                {unseen(i) && <span className="chip-on text-xs">New reply</span>}
                <span className={`${i.status === "fixed" ? "chip-on" : "chip"} text-xs`}>{STATUS_LABEL[i.status] ?? STATUS_LABEL.unknown}</span>
              </span>
            </button>
            {expanded === i.number && <Thread item={i} onSent={onChanged} />}
          </li>
        ))}
      </ul>
    </Collapsible>
  );
}

function Thread({ item, onSent }: { item: Item; onSent: () => void }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sentLocal, setSentLocal] = useState<Reply[]>([]);

  const reply = async () => {
    const body = text.trim();
    setSending(true);
    setErr(null);
    try {
      const res = await fetch(`/api/feedback/${item.number}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: body }),
      });
      if (res.ok) {
        setText("");
        setSentLocal((l) => [...l, { from: "you", body, created_at: new Date().toISOString() }]);
        onSent();
      } else {
        setErr(errorText(res.status));
      }
    } catch {
      setErr(errorText(0));
    } finally {
      setSending(false);
    }
  };

  // Replies from the server replace the local echo once they arrive.
  const server = item.replies ?? [];
  const echo = sentLocal.filter((l) => !server.some((r) => r.from === "you" && r.body === l.body));
  const thread = [...server, ...echo];
  return (
    <div className="mt-2 space-y-2 rounded-xl bg-surface-2 p-3">
      <p className="text-sm whitespace-pre-wrap break-words">{item.message}</p>
      {thread.map((r, n) => (
        <div key={n} className="border-t border-border pt-2">
          <span className="block text-xs text-muted">
            {r.from === "developer" ? "Developer" : "You"} - {new Date(r.created_at).toLocaleDateString()}
          </span>
          <p className="text-sm whitespace-pre-wrap break-words">{r.body}</p>
        </div>
      ))}
      <textarea
        className="field text-sm"
        rows={2}
        maxLength={FEEDBACK_MAX}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setErr(null);
        }}
        aria-label="Reply"
        placeholder="Write a reply"
      />
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-muted" role="status">
          {err}
        </span>
        <button type="button" className="btn-primary px-5 py-2" disabled={sending || !text.trim()} onClick={reply}>
          {sending ? "Sending..." : "Reply"}
        </button>
      </div>
    </div>
  );
}
