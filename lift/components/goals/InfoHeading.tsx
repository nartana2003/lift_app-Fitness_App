"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/**
 * A card heading with an info icon that opens a short note and its source link.
 * Closes on a second tap, a tap outside or Escape (focus goes back to the icon).
 */
export function InfoHeading({
  title,
  className,
  note,
  sourceUrl,
  sourceLabel,
}: {
  title: string;
  className: string;
  note: ReactNode;
  /** The source the note cites; the note stands alone without one. */
  sourceUrl?: string;
  /** Source name, shown as the link text. */
  sourceLabel?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      btn.current?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={wrap} className="relative flex items-center gap-1">
      <h2 className={className}>{title}</h2>
      <button
        ref={btn}
        type="button"
        aria-label={`About ${title}`}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="-m-[13px] p-[13px] text-muted"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5" />
          <path d="M12 8h.01" />
        </svg>
      </button>
      {open && (
        <div id={id} role="note" className="absolute left-0 top-full z-20 mt-1 w-72 max-w-xs rounded-xl border border-border bg-surface p-3 text-sm font-normal shadow-md">
          {note}
          {sourceUrl && (
            <p className="mt-1.5 text-xs text-muted">
              Source:{" "}
              <a href={sourceUrl} target="_blank" rel="noopener noreferrer" className="underline">
                {sourceLabel}
              </a>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** The pill "Edit" button in a goal card's top right corner (44px tap area around a smaller pill). */
export const EDIT_PILL =
  "relative shrink-0 rounded-full border border-border bg-surface-2 px-4 py-1.5 text-sm font-semibold after:absolute after:-inset-[6px] after:content-['']";
