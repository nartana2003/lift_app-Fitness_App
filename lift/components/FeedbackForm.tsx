"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  canReply,
  FEEDBACK_FIRST,
  feedbackCounts,
  followUpHref,
  followUpText,
  loadFeedbackList,
  matchesFilter,
  nextShown,
  readFeedbackCache,
  sortFeedback,
  writeFeedbackCache,
  type FeedbackFilter,
  type FeedbackListItem,
} from "@/lib/feedback/listCache";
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

/** Remembers the developer comments of `i` as seen. */
function markSeen(i: Item): Record<string, number> {
  const next = { ...readSeen(), [i.number]: devCount(i) };
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(next));
  } catch {
    // storage full or blocked: the dot just shows again
  }
  return next;
}

const devCount = (i: Item) => (i.replies ?? []).filter((r) => r.from === "developer").length;
const title = (i: Item) => i.message.split("\n")[0];
const fullDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });

const STATUS_LABEL: Record<Status, string> = { open: "Open", fixed: "Fixed", closed: "Closed", unknown: "Status unavailable" };

function errorText(status: number): string {
  if (status === 503) return "Feedback is not set up yet.";
  if (status === 429) return "Too many messages, try again in a minute.";
  if (status === 401) return "Sign in to send feedback.";
  if (status === 409) return "This feedback is closed. Send new feedback instead.";
  return "Could not send. Check your connection and try again.";
}

/**
 * The saved feedback list for this device, then the server copy. `items` is null until either
 * is there; `settled` turns true once the server answered or failed (`failed` holds its status).
 */
function useFeedbackItems() {
  // Local-only mode knows its user ("") at once, so the saved list is there on the first render.
  const [items, setItems] = useState<Item[] | null>(() => (supabaseConfigured ? null : readFeedbackCache("")));
  const [failed, setFailed] = useState<number | null>(null);
  const [settled, setSettled] = useState(false);
  const user = useRef<Promise<string | null> | null>(null);

  const load = useCallback(async (fresh = false) => {
    user.current ??= feedbackUser();
    const u = await user.current;
    const r = await loadFeedbackList(u ?? "", { fresh });
    setSettled(true);
    // Offline or not signed in: keep what is shown, the form still works.
    if (!r.ok) return setFailed(r.status);
    setFailed(null);
    setItems(r.items);
    if (u !== null) writeFeedbackCache(u, r.items);
  }, []);

  useEffect(() => {
    void (async () => {
      // The list saved on this device shows straight away; the server copy replaces it when it lands.
      user.current ??= feedbackUser();
      const u = await user.current;
      const cached = u === null ? null : readFeedbackCache(u);
      if (cached) setItems((cur) => (cur?.length ? cur : cached));
      await load();
    })();
  }, [load]);

  return { items, failed, settled, load };
}

/** True when any message has a developer reply the user has not opened yet (the same rule as the row dot). */
export function useNewFeedbackReply(): boolean {
  const { items } = useFeedbackItems();
  // Storage is read after mount so the first render matches the server.
  const [seen, setSeen] = useState<Record<string, number> | null>(null);
  useEffect(() => setSeen(readSeen()), []);
  return !!seen && !!items && items.some((i) => devCount(i) > (seen[i.number] ?? 0));
}

/** Profile > Feedback: send a message (it becomes a GitHub issue) and see past ones. */
export function FeedbackForm() {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const { items, load } = useFeedbackItems();

  // "Still happening?" on a fixed or closed thread opens this box as a follow-up to that report.
  useEffect(() => {
    const prefill = followUpText(window.location.search);
    if (prefill) setText((t) => t || prefill);
  }, []);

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
          className="field mt-2 text-base"
          rows={3}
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
      <div className="-mt-1.5 flex items-center justify-between gap-3">
        <span className="text-xs text-muted" aria-live="polite">
          {length} / {FEEDBACK_MAX}
        </span>
        {/* Compact pill; the pseudo-element keeps a 44px tap area. */}
        <button
          type="button"
          className="relative rounded-full bg-accent px-4 py-1.5 text-sm font-semibold text-accent-ink before:absolute before:inset-x-0 before:-inset-y-2 before:content-[''] disabled:bg-border disabled:text-muted"
          disabled={sending || !text.trim()}
          onClick={send}
        >
          {sending ? "Sending..." : "Send"}
        </button>
      </div>
      {msg && (
        <p className={`text-sm ${msg.ok ? "" : "text-muted"}`} role="status">
          {msg.text}
        </p>
      )}

      {items && items.length > 0 && <FeedbackList items={items} />}
    </>
  );
}

function StatusPill({ status }: { status: Status }) {
  return (
    <span
      className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${
        status === "fixed" ? "border-accent bg-accent text-accent-ink" : "border-border text-muted"
      }`}
    >
      {STATUS_LABEL[status] ?? STATUS_LABEL.unknown}
    </span>
  );
}

const FILTERS: { value: FeedbackFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "open", label: "Open" },
  { value: "fixed", label: "Fixed" },
];

/**
 * "Your messages": one row per message, each opening its own thread screen. Open ones first,
 * then newest. Five show at first; past five there are filter chips and a Show more row.
 */
function FeedbackList({ items }: { items: Item[] }) {
  // Only rendered in the browser (the Feedback section opens after load), so storage is read at once.
  const [seen] = useState<Record<string, number>>(readSeen);
  const [filter, setFilter] = useState<FeedbackFilter>("all");
  const [shown, setShown] = useState(FEEDBACK_FIRST);
  const unseen = (i: Item) => devCount(i) > (seen[i.number] ?? 0);
  const chips = items.length > FEEDBACK_FIRST;
  // With no chips the filter is always All (a list that shrinks to five drops a stale filter).
  const active = chips ? filter : "all";
  const counts = feedbackCounts(items);
  const matching = sortFeedback(items).filter((i) => matchesFilter(i, active));
  const rows = matching.slice(0, shown);
  return (
    <div>
      {/* Same label as PrefGroup (components/PreferenceControls.tsx); the chips sit between it and the box. */}
      <p className="px-1 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">Your messages</p>
      {chips && (
        <div className="flex gap-2 pb-2.5" role="group" aria-label="Filter messages">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={active === f.value}
              className={`${active === f.value ? "chip-on" : "chip text-text"} relative font-semibold before:absolute before:inset-x-0 before:-inset-y-2 before:content-['']`}
              onClick={() => {
                setFilter(f.value);
                setShown(FEEDBACK_FIRST);
              }}
            >
              {f.label} <span className="font-medium opacity-70">{counts[f.value]}</span>
            </button>
          ))}
        </div>
      )}
      <div className="rounded-xl border border-border divide-y divide-border">
        {rows.length === 0 ? (
          <p className="px-3.5 py-4 text-center text-sm text-muted" role="status">
            {active === "open" ? "No open messages." : "No fixed messages."}
          </p>
        ) : (
          <FeedbackRows rows={rows} unseen={unseen} />
        )}
        {matching.length > FEEDBACK_FIRST && (
          <button type="button" className="flex min-h-12 w-full items-center justify-center gap-1.5 text-sm font-semibold" onClick={() => setShown((s) => nextShown(s, matching.length))}>
            {shown >= matching.length ? (
              "Show less"
            ) : (
              <>
                Show more <span className="font-medium text-muted">{matching.length - shown} more</span>
              </>
            )}
          </button>
        )}
      </div>
    </div>
  );
}

function FeedbackRows({ rows, unseen }: { rows: Item[]; unseen: (i: Item) => boolean }) {
  return (
    <ul className="divide-y divide-border" aria-label="Your feedback">
      {rows.map((i) => (
        <li key={i.number}>
          <Link href={`/profile/feedback/${i.number}`} className="flex min-h-[52px] items-center gap-2 px-3.5 py-2">
            <span aria-hidden className={`size-2 shrink-0 rounded-full ${unseen(i) ? "bg-accent" : ""}`} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">{title(i)}</span>
              <span className="block text-[11px] text-muted">
                {fullDate(i.created_at)}
                {unseen(i) && " · new reply"}
              </span>
            </span>
            <StatusPill status={i.status} />
            <svg viewBox="0 0 24 24" className="size-4 shrink-0 text-muted" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M9 6l6 6-6 6" />
            </svg>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Profile > Feedback > one message: a chat-style thread with the developer's replies. */
export function FeedbackThread({ number }: { number: number }) {
  const { items, failed, settled, load } = useFeedbackItems();
  const item = items?.find((i) => i.number === number);

  // Opening the thread (or a new answer arriving while it is open) marks the developer's comments as seen.
  useEffect(() => {
    if (item) markSeen(item);
  }, [item]);

  const back = (
    <Link href="/profile?feedback=open" className="-ml-2 inline-flex min-h-11 items-center gap-1 pr-2 text-sm font-semibold">
      <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M15 6l-6 6 6 6" />
      </svg>
      Feedback
    </Link>
  );

  if (!item) {
    const note = !settled ? "Loading..." : failed !== null ? errorText(failed) : "Message not found";
    return (
      <div className="py-1.5">
        {back}
        <p className="mt-4 text-sm text-muted" role="status">
          {note}
        </p>
      </div>
    );
  }

  return (
    <div className="py-1.5">
      {back}
      <div className="mt-2 flex items-start gap-2">
        <h1 className="min-w-0 flex-1 text-lg font-bold leading-snug [overflow-wrap:anywhere]">{title(item)}</h1>
        <span className="mt-1">
          <StatusPill status={item.status} />
        </span>
      </div>
      <p className="text-xs text-muted">{fullDate(item.created_at)}</p>
      <Thread item={item} onSent={() => void load(true)} />
    </div>
  );
}

function Bubble({ mine, body, date }: { mine: boolean; body: string; date: string }) {
  return (
    <li
      className={`max-w-[86%] rounded-2xl px-3 py-2 text-sm whitespace-pre-wrap [overflow-wrap:anywhere] ${
        mine ? "self-end rounded-br-md bg-accent text-accent-ink" : "self-start rounded-bl-md bg-surface-2"
      }`}
    >
      {body}
      <span className={`mt-0.5 block text-[11px] ${mine ? "text-accent-ink" : "text-muted"}`}>
        {mine ? <span className="sr-only">You, </span> : "Developer, "}
        {shortDate(date)}
      </span>
    </li>
  );
}

function Thread({ item, onSent }: { item: Item; onSent: () => void }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sentLocal, setSentLocal] = useState<Reply[]>([]);

  const open = canReply(item.status);

  const reply = async () => {
    // Fixed or closed: no reply (the server refuses it too).
    if (!open) return;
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
        // Closed since this screen loaded: reload so the reply bar turns into the closed note.
        if (res.status === 409) onSent();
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
  const off = sending || !text.trim();
  return (
    <>
      {/* The first bubble is the message itself. */}
      <ul className="mt-4 flex flex-col gap-2" aria-label="Conversation">
        <Bubble mine body={item.message} date={item.created_at} />
        {thread.map((r, n) => (
          <Bubble key={n} mine={r.from !== "developer"} body={r.body} date={r.created_at} />
        ))}
      </ul>
      {/* Spacer so the last bubble clears the pinned reply bar. */}
      <div className="h-24" aria-hidden />
      {/* Sits on the tab bar: 51px (border, pt-2, icon, label) plus its pb-safe. The tab bar is z-40, so a sub-pixel overlap is hidden. */}
      <div className="fixed inset-x-0 bottom-[calc(51px+max(env(safe-area-inset-bottom),8px))] z-30 mx-auto max-w-lg bg-bg px-4 pt-2">
        {open ? (
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!off) void reply();
            }}
          >
            <input
              className="field min-w-0 flex-1 rounded-full py-2 text-base"
              maxLength={FEEDBACK_MAX}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setErr(null);
              }}
              aria-label="Reply"
              placeholder="Write a reply"
            />
            <button
              type="submit"
              className="grid size-11 shrink-0 place-items-center rounded-full bg-accent text-accent-ink disabled:bg-border disabled:text-muted"
              disabled={off}
              aria-label="Send reply"
              aria-busy={sending}
            >
              <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M12 19V5M6 11l6-6 6 6" />
              </svg>
            </button>
          </form>
        ) : (
          // Fixed or closed: no reply box, a way back to the compose form instead.
          <div className="flex flex-col gap-1.5">
            <p className="text-center text-xs text-muted">{item.status === "fixed" ? "This feedback is marked fixed." : "This feedback is closed."}</p>
            <Link href={followUpHref(item.number)} className="flex min-h-11 items-center justify-center rounded-full bg-accent px-4 text-sm font-semibold text-accent-ink">
              Still happening? Send new feedback
            </Link>
          </div>
        )}
        <p className="mt-1 min-h-4 text-xs text-muted" role="status">
          {open && err}
        </p>
      </div>
    </>
  );
}
