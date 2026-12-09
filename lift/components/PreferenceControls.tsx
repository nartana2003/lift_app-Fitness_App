"use client";

import { useRef } from "react";

/** Small caps label above a rounded card of preference rows. */
export function PrefGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="px-1 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</p>
      <div className="rounded-xl border border-border divide-y divide-border">{children}</div>
    </div>
  );
}

/** One row: label and optional sub-line on the left, the control on the right. */
export function PrefRow({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-[52px] items-center justify-between gap-3 px-3.5 py-2">
      <div className="min-w-0">
        <p className="text-sm font-semibold">{label}</p>
        {hint && <p className="text-[11px] text-muted">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

export type SegmentOption<T extends string | number> = { value: T; label: string; ariaLabel?: string };

/** Compact segmented radio control. Arrow keys move the selection. */
export function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: SegmentOption<T>[];
  onChange: (v: T) => void;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (from: number, step: number) => {
    const i = (from + step + options.length) % options.length;
    onChange(options[i].value);
    refs.current[i]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className="flex shrink-0 rounded-full border border-border bg-surface-2 p-0.5">
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <button
            key={String(o.value)}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={o.ariaLabel}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                e.preventDefault();
                move(i, 1);
              } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                e.preventDefault();
                move(i, -1);
              }
            }}
            className={`relative rounded-full px-3 py-1 text-xs font-semibold before:absolute before:inset-x-0 before:-inset-y-2.5 before:content-[''] ${
              on ? "bg-accent text-accent-ink" : "text-muted"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** On/off switch. Space and Enter toggle (native button behaviour). */
export function Switch({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 before:absolute before:-inset-x-1 before:-inset-y-2.5 before:content-[''] ${
        checked ? "bg-accent" : "bg-border"
      }`}
    >
      <span
        className={`absolute top-0.5 left-0.5 size-5 rounded-full shadow-sm transition-transform ${checked ? "translate-x-5 bg-accent-ink" : "bg-muted"}`}
      />
    </button>
  );
}
