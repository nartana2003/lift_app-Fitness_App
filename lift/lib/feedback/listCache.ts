/**
 * Client side of the "Your feedback" list. The server reads Supabase and then
 * GitHub, which can take seconds, so Profile starts the request when it opens
 * (one shared request, reused for a short while) and the Feedback section
 * shows the last list it saw on this device straight away.
 *
 * The saved copy is keyed by user id, so another account on the same device
 * never sees it, and its "lift:" prefix means an account takeover clears it
 * (clearAppLocalStorage in lib/offline/owner.ts).
 */

export const FEEDBACK_CACHE_KEY = "lift:feedback";
/** How long a finished or running request is reused before the next one goes out. */
export const FEEDBACK_REUSE_MS = 30_000;

export type FeedbackListItem = {
  number: number;
  message: string;
  created_at: string;
  status: "open" | "fixed" | "closed" | "unknown";
  replies?: { from: "developer" | "you"; body: string; created_at: string }[];
};
export type FeedbackListResult = { ok: true; items: FeedbackListItem[] } | { ok: false; status: number };

type Store = Pick<Storage, "getItem" | "setItem">;
const browserStore = (): Store | undefined => (typeof localStorage !== "undefined" ? localStorage : undefined);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Only items the list can render; anything else in the saved copy is dropped. */
function isItem(v: unknown): v is FeedbackListItem {
  return isObj(v) && typeof v.number === "number" && typeof v.message === "string" && typeof v.created_at === "string" && typeof v.status === "string";
}

export function readFeedbackCache(user: string, store: Store | undefined = browserStore()): FeedbackListItem[] | null {
  try {
    const v = JSON.parse(store?.getItem(FEEDBACK_CACHE_KEY) ?? "null") as unknown;
    if (!isObj(v) || v.user !== user || !Array.isArray(v.items)) return null;
    return v.items.filter(isItem);
  } catch {
    return null;
  }
}

export function writeFeedbackCache(user: string, items: FeedbackListItem[], store: Store | undefined = browserStore()): void {
  try {
    store?.setItem(FEEDBACK_CACHE_KEY, JSON.stringify({ user, items }));
  } catch {
    // storage full or blocked: the next open just waits for the server
  }
}

let last: { user: string; at: number; result: Promise<FeedbackListResult> } | null = null;

/**
 * GET /api/feedback for `user`, shared: a call within FEEDBACK_REUSE_MS of the
 * last one for the same user gets that same request. `fresh` always sends a
 * new one (after a send or a reply). A failed request is never reused.
 */
export function loadFeedbackList(user: string, { fresh = false, now = Date.now(), fetchFn = fetch } = {}): Promise<FeedbackListResult> {
  if (!fresh && last && last.user === user && now - last.at < FEEDBACK_REUSE_MS) return last.result;
  const entry = {
    user,
    at: now,
    result: (async (): Promise<FeedbackListResult> => {
      try {
        const res = await fetchFn("/api/feedback");
        if (!res.ok) return { ok: false, status: res.status };
        const data = (await res.json()) as { items?: unknown };
        return { ok: true, items: Array.isArray(data.items) ? data.items.filter(isItem) : [] };
      } catch {
        return { ok: false, status: 0 };
      }
    })(),
  };
  last = entry;
  void entry.result.then((r) => {
    if (!r.ok && last === entry) last = null;
  });
  return entry.result;
}

/** Test seam: forget the shared request. */
export function resetFeedbackList(): void {
  last = null;
}

/** A reply is taken unless the issue is fixed or closed (an unknown status leaves it to the server). */
export const canReply = (status: FeedbackListItem["status"]) => status !== "fixed" && status !== "closed";

/** "Your messages" filter chips. Fixed also holds closed (and any non-open) messages, so there are only three. */
export type FeedbackFilter = "all" | "open" | "fixed";
/** Rows shown at first and after a filter change, and how many each "Show more" adds. */
export const FEEDBACK_FIRST = 5;
export const FEEDBACK_STEP = 10;

/** Open messages first, then newest first (the higher issue number on a tie). */
export function sortFeedback(items: FeedbackListItem[]): FeedbackListItem[] {
  const rank = (i: FeedbackListItem) => (i.status === "open" ? 0 : 1);
  return [...items].sort((a, b) => rank(a) - rank(b) || Date.parse(b.created_at) - Date.parse(a.created_at) || b.number - a.number);
}

export const matchesFilter = (i: FeedbackListItem, f: FeedbackFilter) => f === "all" || (f === "open") === (i.status === "open");

export function feedbackCounts(items: FeedbackListItem[]): Record<FeedbackFilter, number> {
  const open = items.filter((i) => i.status === "open").length;
  return { all: items.length, open, fixed: items.length - open };
}

/** Rows after a tap on the bottom row: 10 more, or back to the first 5 once all `total` are showing. */
export const nextShown = (shown: number, total: number) => (shown >= total ? FEEDBACK_FIRST : shown + FEEDBACK_STEP);

/** Profile link that opens the Feedback compose box as a follow-up to issue `n`. */
export const followUpHref = (n: number) => `/profile?feedback=open&followup=${n}`;

/** Compose prefill for a `?followup=<n>` search string: "Follow-up to #n: ", or "" when there is none. */
export function followUpText(search: string): string {
  const n = new URLSearchParams(search).get("followup");
  return n && /^[1-9]\d{0,8}$/.test(n) ? `Follow-up to #${n}: ` : "";
}
