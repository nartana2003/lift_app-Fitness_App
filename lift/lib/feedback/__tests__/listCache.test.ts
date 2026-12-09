import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  canReply,
  FEEDBACK_CACHE_KEY,
  FEEDBACK_FIRST,
  FEEDBACK_REUSE_MS,
  FEEDBACK_STEP,
  feedbackCounts,
  followUpHref,
  followUpText,
  loadFeedbackList,
  matchesFilter,
  nextShown,
  readFeedbackCache,
  resetFeedbackList,
  sortFeedback,
  writeFeedbackCache,
  type FeedbackListItem,
} from "../listCache";

function memoryStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), map: m };
}

const item = (n: number): FeedbackListItem => ({ number: n, message: `m${n}`, created_at: "2026-11-01T10:00:00Z", status: "open" });
const ok = (items: unknown[]) => vi.fn(async () => Response.json({ items }));

describe("feedback list cache", () => {
  it("round-trips the list for the same user", () => {
    const s = memoryStore();
    writeFeedbackCache("u1", [item(1), item(2)], s);
    expect(readFeedbackCache("u1", s)).toEqual([item(1), item(2)]);
  });

  it("never returns another user's list", () => {
    const s = memoryStore();
    writeFeedbackCache("u1", [item(1)], s);
    expect(readFeedbackCache("u2", s)).toBeNull();
  });

  it("uses a lift: key, so an account takeover clears it", () => {
    expect(FEEDBACK_CACHE_KEY.startsWith("lift:")).toBe(true);
  });

  it("drops malformed entries and survives broken JSON or no storage", () => {
    const s = memoryStore();
    s.setItem(FEEDBACK_CACHE_KEY, JSON.stringify({ user: "u1", items: [item(1), { number: "2" }, null, "x"] }));
    expect(readFeedbackCache("u1", s)).toEqual([item(1)]);
    s.setItem(FEEDBACK_CACHE_KEY, "{not json");
    expect(readFeedbackCache("u1", s)).toBeNull();
    s.setItem(FEEDBACK_CACHE_KEY, JSON.stringify({ user: "u1", items: "nope" }));
    expect(readFeedbackCache("u1", s)).toBeNull();
    expect(readFeedbackCache("u1", undefined)).toBeNull();
    expect(() => writeFeedbackCache("u1", [], undefined)).not.toThrow();
  });

  it("a full or blocked storage does not throw", () => {
    const s = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
    expect(() => writeFeedbackCache("u1", [item(1)], s)).not.toThrow();
  });
});

describe("loadFeedbackList", () => {
  beforeEach(() => resetFeedbackList());

  it("shares one request for the same user within the reuse window", async () => {
    const fetchFn = ok([item(1)]);
    const a = loadFeedbackList("u1", { now: 1000, fetchFn });
    const b = loadFeedbackList("u1", { now: 1000 + FEEDBACK_REUSE_MS - 1, fetchFn });
    expect(b).toBe(a);
    expect(await a).toEqual({ ok: true, items: [item(1)] });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("sends a new request after the window, for another user, or when fresh", async () => {
    const fetchFn = ok([]);
    await loadFeedbackList("u1", { now: 0, fetchFn });
    await loadFeedbackList("u1", { now: FEEDBACK_REUSE_MS, fetchFn });
    await loadFeedbackList("u2", { now: FEEDBACK_REUSE_MS, fetchFn });
    await loadFeedbackList("u2", { now: FEEDBACK_REUSE_MS, fetchFn, fresh: true });
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });

  it("never reuses a failed request", async () => {
    const fetchFn = vi.fn(async () => new Response(null, { status: 401 }));
    expect(await loadFeedbackList("u1", { now: 0, fetchFn })).toEqual({ ok: false, status: 401 });
    const offline = vi.fn(async () => Promise.reject(new Error("offline")));
    expect(await loadFeedbackList("u1", { now: 1, fetchFn: offline })).toEqual({ ok: false, status: 0 });
    const good = ok([item(1)]);
    expect(await loadFeedbackList("u1", { now: 2, fetchFn: good })).toEqual({ ok: true, items: [item(1)] });
    expect(good).toHaveBeenCalledTimes(1);
  });

  it("keeps only renderable items from the server", async () => {
    const fetchFn = ok([item(1), { number: 2 }]);
    expect(await loadFeedbackList("u1", { now: 0, fetchFn })).toEqual({ ok: true, items: [item(1)] });
    resetFeedbackList();
    const noList = vi.fn(async () => Response.json({}));
    expect(await loadFeedbackList("u1", { now: 0, fetchFn: noList })).toEqual({ ok: true, items: [] });
  });
});

describe("closed feedback threads", () => {
  it("takes replies only while the issue is not fixed or closed", () => {
    expect(canReply("open")).toBe(true);
    expect(canReply("unknown")).toBe(true);
    expect(canReply("fixed")).toBe(false);
    expect(canReply("closed")).toBe(false);
  });
  it("links back to the open Feedback section with the follow-up number", () => {
    expect(followUpHref(5)).toBe("/profile?feedback=open&followup=5");
    expect(followUpText("?feedback=open&followup=5")).toBe("Follow-up to #5: ");
  });
  it("prefills nothing without a plain issue number", () => {
    for (const q of ["", "?feedback=open", "?followup=", "?followup=0", "?followup=05", "?followup=5.0", "?followup=-5", "?followup=%205", "?followup=1234567890", "?followup=<b>"]) {
      expect(followUpText(q), q).toBe("");
    }
  });
});

describe("Your messages: sort, chips and paging", () => {
  const at = (n: number, status: FeedbackListItem["status"], created_at: string): FeedbackListItem => ({ number: n, message: `m${n}`, created_at, status });

  it("puts open messages first, then newest first, then the higher number on a tie", () => {
    const items = [
      at(1, "fixed", "2026-12-09T10:00:00Z"),
      at(2, "open", "2026-11-01T10:00:00Z"),
      at(3, "closed", "2026-12-01T10:00:00Z"),
      at(4, "open", "2026-12-05T10:00:00Z"),
      at(5, "unknown", "2026-12-01T10:00:00Z"),
    ];
    expect(sortFeedback(items).map((i) => i.number)).toEqual([4, 2, 1, 5, 3]);
    // The input is left as it was.
    expect(items.map((i) => i.number)).toEqual([1, 2, 3, 4, 5]);
  });

  it("compares dates as times, not text", () => {
    const items = [at(1, "fixed", "2026-12-01T10:00:00.5+00:00"), at(2, "fixed", "2026-12-01T11:00:00Z")];
    expect(sortFeedback(items).map((i) => i.number)).toEqual([2, 1]);
  });

  it("counts All, Open and Fixed, with closed and unknown under Fixed", () => {
    const items = [at(1, "open", "x"), at(2, "fixed", "x"), at(3, "closed", "x"), at(4, "unknown", "x"), at(5, "open", "x")];
    expect(feedbackCounts(items)).toEqual({ all: 5, open: 2, fixed: 3 });
    expect(feedbackCounts([])).toEqual({ all: 0, open: 0, fixed: 0 });
    expect(items.filter((i) => matchesFilter(i, "fixed")).map((i) => i.number)).toEqual([2, 3, 4]);
    expect(items.filter((i) => matchesFilter(i, "open")).map((i) => i.number)).toEqual([1, 5]);
    expect(items.filter((i) => matchesFilter(i, "all"))).toHaveLength(5);
  });

  it("shows 5, adds 10 per tap, and goes back to 5 once all are showing", () => {
    expect([FEEDBACK_FIRST, FEEDBACK_STEP]).toEqual([5, 10]);
    // 20 messages: two taps to see them all, the third collapses.
    expect(nextShown(5, 20)).toBe(15);
    expect(nextShown(15, 20)).toBe(25);
    expect(nextShown(25, 20)).toBe(5);
    expect(nextShown(20, 20)).toBe(5);
    expect(nextShown(5, 8)).toBe(15);
  });
});
