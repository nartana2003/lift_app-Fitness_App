"use client";

/**
 * May this account use the Coach beta? One shared answer for the Coach page and
 * the tab bar, from GET /api/coach/access. Only decides what is shown: the
 * server checks the Coach AI routes again (lib/coachAccess.ts).
 *
 * The last answer is kept on the device with the user id it belongs to, so the
 * Coach works offline for a tester and another account never inherits it.
 */
import { useSyncExternalStore } from "react";
import { SESSION_WAIT_MS } from "./profile";
import { supabaseBrowser } from "./supabase/client";
import { supabaseConfigured } from "./supabase/configured";

/** The "lift:" prefix means erase and account takeover clear it (clearAppLocalStorage in lib/offline/owner.ts). */
export const COACH_ACCESS_KEY = "lift:coach-access";

type Saved = { user: string; allowed: boolean };

function readSaved(): Saved | null {
  try {
    const v = JSON.parse(localStorage.getItem(COACH_ACCESS_KEY) ?? "null") as Partial<Saved> | null;
    return v && typeof v.user === "string" && typeof v.allowed === "boolean" ? { user: v.user, allowed: v.allowed } : null;
  } catch {
    return null;
  }
}

function writeSaved(v: Saved | null) {
  try {
    if (v) localStorage.setItem(COACH_ACCESS_KEY, JSON.stringify(v));
    else localStorage.removeItem(COACH_ACCESS_KEY);
  } catch {
    // storage full or blocked: the next load asks the server
  }
}

let allowed = false;
let user: string | null = null;
/** Which user the server has answered for, or is being asked about, since the app loaded. */
let asked: string | null = null;
let started = false;
const listeners = new Set<() => void>();

function set(next: boolean) {
  if (next === allowed) return;
  allowed = next;
  listeners.forEach((l) => l());
}

/** Asks once per user and app load; a failed request leaves the last answer and may be sent again. */
async function ask() {
  const id = user;
  if (!id || asked === id) return;
  asked = id;
  let answer: unknown;
  try {
    const res = await fetch("/api/coach/access", { cache: "no-store" });
    if (res.ok) answer = ((await res.json()) as { allowed?: unknown } | null)?.allowed;
  } catch {
    // offline: keep the last answer
  }
  if (user !== id) return; // another account signed in meanwhile
  if (typeof answer !== "boolean") {
    asked = null;
    return;
  }
  writeSaved({ user: id, allowed: answer });
  set(answer);
}

function onUser(id: string) {
  if (id !== user) {
    user = id;
    asked = null;
    const saved = readSaved();
    if (saved && saved.user !== id) writeSaved(null);
    set(saved?.user === id && saved.allowed);
  }
  void ask();
}

function start() {
  if (started) return;
  started = true;
  // Offline with an expired session Supabase gives no user (or only after long
  // retries). Signing in needs the network, and any other account or sign-out
  // seen here drops the saved answer, so it still belongs to this account.
  const useSaved = () => {
    if (!user) set(readSaved()?.allowed === true);
  };
  setTimeout(useSaved, SESSION_WAIT_MS);
  supabaseBrowser().auth.onAuthStateChange((event: string, session: { user?: { id: string } } | null) => {
    if (session?.user) return onUser(session.user.id);
    if (event === "SIGNED_OUT") {
      user = null;
      asked = null;
      writeSaved(null);
      set(false);
    } else useSaved();
  });
  window.addEventListener("online", () => void ask());
}

function subscribe(listener: () => void) {
  if (!supabaseConfigured) return () => {};
  listeners.add(listener);
  start();
  return () => {
    listeners.delete(listener);
  };
}

/** True for a Coach beta tester, and always in local-only mode. False until known. */
export function useCoachAccess(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => !supabaseConfigured || allowed,
    () => !supabaseConfigured,
  );
}
