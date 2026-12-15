"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { elapsedSec, fmtDuration, MAX_DISTANCE_KM, parseDuration } from "@/lib/cardio";

/**
 * Time typed by hand ("20:00", or digits only: "2000" is 20:00). Keeps its own
 * text while focused and saves on blur or Enter; text that cannot be read goes
 * back to the saved time.
 */
export function DurationInput({
  sec,
  onChangeSec,
  placeholderSec,
  className = "",
  label,
}: {
  sec: number | "";
  onChangeSec: (sec: number | "") => void;
  placeholderSec?: number;
  className?: string;
  label: string;
}) {
  const shown = sec === "" || sec === 0 ? "" : fmtDuration(sec);
  const [text, setText] = useState(shown);
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setText(shown);
  }, [shown]);

  function commit() {
    const v = parseDuration(text);
    if (v === null) setText(shown);
    else {
      onChangeSec(v || "");
      setText(v ? fmtDuration(v) : "");
    }
  }

  return (
    <input
      className={className}
      inputMode="numeric"
      aria-label={label}
      value={text}
      placeholder={placeholderSec ? fmtDuration(placeholderSec) : "0:00"}
      onFocus={(e) => {
        focused.current = true;
        e.currentTarget.select();
      }}
      onBlur={() => {
        focused.current = false;
        commit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      onChange={(e) => {
        if (/^[\d:]*$/.test(e.target.value)) setText(e.target.value);
      }}
    />
  );
}

/** Distance in km. Keeps its own text while focused so "6." is not rewritten mid-keystroke. */
export function DistanceInput({
  km,
  onChangeKm,
  placeholderKm,
  className = "",
  label,
}: {
  km: number | "";
  onChangeKm: (km: number | "") => void;
  placeholderKm?: number;
  className?: string;
  label: string;
}) {
  const shown = km === "" || km === 0 ? "" : String(km);
  const [text, setText] = useState(shown);
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setText(shown);
  }, [shown]);

  return (
    <input
      className={className}
      inputMode="decimal"
      aria-label={label}
      value={text}
      placeholder={placeholderKm ? String(placeholderKm) : "0"}
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false;
        setText(shown);
      }}
      onChange={(e) => {
        const raw = e.target.value.replace(",", ".");
        if (!/^\d*\.?\d{0,2}$/.test(raw)) return;
        const n = parseFloat(raw);
        if (n > MAX_DISTANCE_KM) return;
        setText(raw);
        onChangeKm(raw === "" || Number.isNaN(n) || n === 0 ? "" : n);
      }}
    />
  );
}

/**
 * Current time of a running stopwatch. The clock is read on every render (so
 * the first render after Start is already right, never a stale value) and
 * checked every 250 ms so the shown second turns over on time.
 */
export function useStopwatch(from: number | undefined): number {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (from == null) return () => {};
      const t = setInterval(onChange, 250);
      return () => clearInterval(t);
    },
    [from],
  );
  return useSyncExternalStore(
    subscribe,
    () => (from == null ? 0 : elapsedSec(from, Date.now())),
    () => 0,
  );
}

/**
 * The cardio time box (approved mockup B3): the play control sits inside it.
 * Play starts the stopwatch (the box turns black, the icon becomes stop); stop
 * fills the time. The numbers can be typed by hand when it is not running.
 */
export function TimeBox({
  sec,
  timerFrom,
  done,
  placeholderSec,
  setLabel,
  onStart,
  onStop,
  onChangeSec,
}: {
  sec: number | "";
  timerFrom: number | undefined;
  done: boolean;
  placeholderSec?: number;
  /** "set 1", used in the labels. */
  setLabel: string;
  onStart: () => void;
  onStop: () => void;
  onChangeSec: (sec: number | "") => void;
}) {
  const running = timerFrom != null;
  const live = useStopwatch(timerFrom);
  return (
    // The outline is an inset ring, not a border: a border would leave the play button 42px tall.
    <div className={`flex h-11 items-center overflow-hidden rounded-lg ring-1 ring-inset ${running ? "ring-accent bg-accent text-accent-ink" : "ring-border bg-surface-2"}`}>
      <button
        type="button"
        className="grid h-full w-11 shrink-0 place-items-center disabled:opacity-40 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-current"
        aria-label={running ? `Stop timer, ${setLabel}` : `Start timer, ${setLabel}`}
        aria-pressed={running}
        disabled={done && !running}
        onClick={running ? onStop : onStart}
      >
        {running ? (
          <svg viewBox="0 0 24 24" className="size-3.5" fill="currentColor" aria-hidden>
            <path d="M6 6h12v12H6z" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" className="size-3.5" fill="currentColor" aria-hidden>
            <path d="M8 5v14l11-7z" />
          </svg>
        )}
      </button>
      {running ? (
        <span className="min-w-0 flex-1 pr-1.5 text-center text-base font-semibold tabular-nums" role="timer" aria-label={`Time, ${setLabel}, running`}>
          {fmtDuration(live)}
        </span>
      ) : (
        <DurationInput
          className="h-full min-w-0 flex-1 bg-transparent pr-1.5 text-center text-base tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-r-lg"
          label={`Time, ${setLabel}`}
          sec={sec}
          placeholderSec={placeholderSec}
          onChangeSec={onChangeSec}
        />
      )}
    </div>
  );
}
