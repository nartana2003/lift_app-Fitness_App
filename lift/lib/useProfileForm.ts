"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { supabaseBrowser } from "./supabase/client";
import { supabaseConfigured } from "./supabase/configured";
import { changedFields, emptyProfile, loadProfileStatus, saveProfile, type Profile } from "./profile";

// The last save started on any screen. A load waits for it, so going back from Edit profile
// straight after typing shows the new values instead of the copy read before the save landed.
let saving: Promise<unknown> = Promise.resolve();
/** The longest a load waits for that save. */
export const SAVE_WAIT_MS = 1500;

/**
 * The profile as shown on Profile and Edit profile: loaded once, autosaved a moment after an
 * edit, and saved at once when the screen is left with an edit still waiting.
 */
export function useProfileForm(flash: (msg: string) => void) {
  const [profile, setProfile] = useState<Profile>(emptyProfile());
  const [signedIn, setSignedIn] = useState(false);
  // The profile as last loaded or saved; null until a load could be trusted. Autosave waits for it.
  const baseline = useRef<Profile | null>(null);
  // What an untrusted load put on screen, so edits made meanwhile survive the later trusted load.
  const shown = useRef<Profile>(emptyProfile());
  // The profile on screen now, for the save when the screen is left.
  const latest = useRef<Profile>(profile);
  const [loadFailed, setLoadFailed] = useState(false);
  // False until the first profile load lands, so the header shows a stable skeleton instead of placeholder text.
  const [ready, setReady] = useState(false);

  const load = useCallback(async () => {
    if (baseline.current) return;
    // Capped, so a stalled cloud push cannot hold the screen on its skeleton; the local write lands well before.
    await Promise.race([saving.catch(() => {}), new Promise((r) => setTimeout(r, SAVE_WAIT_MS))]);
    // A failed local read must not leave the page on its skeleton: show an empty profile and never save it.
    const r = await loadProfileStatus().catch(() => ({ profile: emptyProfile(), status: "error" as const, reliable: false, pending: [] as string[] }));
    let p = r.profile;
    if (supabaseConfigured) {
      try {
        // The stored session, not a server round trip: it only fills the email and the Sign out button.
        const { data } = await supabaseBrowser().auth.getSession();
        const user = data.session?.user;
        setSignedIn(!!user);
        p = { ...p, email: p.email || user?.email || "" };
      } catch {}
    }
    if (baseline.current) return;
    // Keep anything typed before this load arrived; after a trusted load autosave sends just that.
    const before = shown.current;
    shown.current = p;
    setReady(true);
    setProfile((cur) => {
      const merged = { ...p };
      for (const k of changedFields(before, cur)) (merged as Record<string, string>)[k] = cur[k];
      return merged;
    });
    if (!r.reliable) {
      // The cloud copy could not be read: show what we have, but never save it over the cloud.
      setLoadFailed(true);
      return;
    }
    baseline.current = p;
    setLoadFailed(false);
    // Fields an earlier save could not push go up now.
    if (r.pending.length) void saveProfile(p, p);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // A failed or not-ready cloud read is retried once the session appears or the device is back online.
  useEffect(() => {
    if (!loadFailed || !supabaseConfigured) return;
    const retry = () => void load();
    window.addEventListener("online", retry);
    let unsubscribe = () => {};
    try {
      const { data } = supabaseBrowser().auth.onAuthStateChange((_event: string, session: { user?: unknown } | null) => {
        if (session?.user) retry();
      });
      unsubscribe = () => data.subscription.unsubscribe();
    } catch {}
    return () => {
      window.removeEventListener("online", retry);
      unsubscribe();
    };
  }, [loadFailed, load]);

  // Saves on its own a moment after you stop typing — no Save button. Only after a
  // trusted load, and only when something actually changed.
  useEffect(() => {
    latest.current = profile;
    const base = baseline.current;
    if (!base || !changedFields(base, profile).length) return;
    const t = setTimeout(async () => {
      const save = saveProfile(profile, base);
      saving = save;
      const synced = await save;
      baseline.current = profile;
      flash(supabaseConfigured && !synced ? "Saved on this device" : "Saved");
    }, 700);
    return () => clearTimeout(t);
  }, [profile, flash]);

  // Leaving the screen before the autosave fired still saves the edit.
  useEffect(
    () => () => {
      const base = baseline.current;
      if (base && changedFields(base, latest.current).length) saving = saveProfile(latest.current, base).catch(() => false);
    },
    [],
  );

  const set = <K extends keyof Profile>(k: K, v: Profile[K]) => setProfile((p) => ({ ...p, [k]: v }));

  return { profile, set, ready, loadFailed, signedIn };
}
