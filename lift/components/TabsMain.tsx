"use client";

import { useRestActive } from "@/lib/restTimer";

/** Tab screens' content column. Extra bottom room while the docked rest card shows, so content scrolls clear of it. */
export function TabsMain({ children }: { children: React.ReactNode }) {
  const resting = useRestActive();
  return (
    <main className={`pt-safe ${resting ? "pb-56" : "pb-28"} px-4 max-w-lg mx-auto min-h-dvh min-w-0 break-words`}>{children}</main>
  );
}
