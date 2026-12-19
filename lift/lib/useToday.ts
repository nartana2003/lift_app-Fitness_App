"use client";

import { useEffect, useState } from "react";
import { dayKey } from "./planner";

/** Local YYYY-MM-DD for today, updated at local midnight and when the page becomes visible again. */
export function useToday(): string {
  const [today, setToday] = useState(() => dayKey(new Date()));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sync = () => {
      setToday(dayKey(new Date()));
      arm();
    };
    // One timer to the next local midnight (a few ms past it, so the key has changed).
    function arm() {
      clearTimeout(timer);
      const now = new Date();
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = setTimeout(sync, next.getTime() - now.getTime() + 50);
    }
    const onVisible = () => {
      if (document.visibilityState === "visible") sync();
    };
    sync();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return today;
}
