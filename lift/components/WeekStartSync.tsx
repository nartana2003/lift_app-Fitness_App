"use client";

import { useEffect } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { syncWeekStart } from "@/lib/push/client";
import { getSettings } from "@/lib/settings";

/** Mounted once in the root layout: tells the server the week start when the app opens, it changes, or the phone is back online. */
export function WeekStartSync() {
  const weekStart = useLiveQuery(async () => (await getSettings()).weekStart, []);
  useEffect(() => {
    if (weekStart === undefined) return;
    const sync = () => void syncWeekStart();
    sync();
    window.addEventListener("online", sync);
    return () => window.removeEventListener("online", sync);
  }, [weekStart]);
  return null;
}
