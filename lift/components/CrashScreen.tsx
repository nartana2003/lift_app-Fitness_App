"use client";

import { useEffect } from "react";
import { MessageScreen } from "@/components/MessageScreen";
import { reportCrash } from "@/lib/monitoring/report";

/** Shown by app/error.tsx and app/global-error.tsx. Reports the error once. */
export function CrashScreen({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => reportCrash(error), [error]);
  return (
    <MessageScreen title="Something went wrong" text="Try again, or go back to Home. Anything you already saved is still on this device.">
      <button type="button" className="btn-primary w-full" onClick={() => retry()}>
        Try again
      </button>
      {/* A full page load, so a broken page state is cleared. */}
      <button type="button" className="btn-ghost w-full" onClick={() => window.location.assign("/")}>
        Go to Home
      </button>
    </MessageScreen>
  );
}
