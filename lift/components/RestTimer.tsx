"use client";

import { fmtClock, restTimer, useRestTimer } from "@/lib/restTimer";

/** `dock` sits the card just above the tab bar (tab screens) instead of at the bottom of the screen. */
export function RestTimer({ dock = false }: { dock?: boolean }) {
  const { timer, remaining } = useRestTimer();
  if (!timer) return null;
  const done = remaining === 0;
  const pct = Math.min(100, ((timer.total - remaining) / timer.total) * 100);

  return (
    <div
      className={`fixed inset-x-0 z-30 px-4 pointer-events-none ${
        dock ? "bottom-[calc(4.5rem+env(safe-area-inset-bottom))]" : "bottom-3 pb-safe"
      }`}
    >
      <div
        className={`pointer-events-auto max-w-lg mx-auto rounded-2xl border overflow-hidden ${
          done ? "bg-accent text-accent-ink border-accent animate-pulse" : "bg-surface-2 border-border"
        }`}
      >
        <div className="relative">
          {!done && <div className="absolute inset-y-0 left-0 bg-accent/15" style={{ width: `${pct}%` }} />}
          <div className="relative flex items-center gap-2 px-3 py-2.5">
            <div className="flex-1">
              <p className={`text-[11px] uppercase tracking-wide ${done ? "" : "text-muted"}`}>
                {done ? "Rest over — next set!" : timer.label}
              </p>
              <p className="text-2xl font-bold tabular-nums">{fmtClock(remaining)}</p>
            </div>
            {!done && (
              <>
                <button className="chip" onClick={() => restTimer.add(-15)}>−15s</button>
                <button className="chip" onClick={() => restTimer.add(15)}>+15s</button>
              </>
            )}
            <button className={done ? "chip border-accent-ink" : "chip"} onClick={() => restTimer.stop()}>
              {done ? "OK" : "Skip"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
