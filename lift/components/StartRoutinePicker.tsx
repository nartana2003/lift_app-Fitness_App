"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Routine } from "@/lib/routines";

type Item = Pick<Routine, "id" | "name"> & { exercises: unknown[] };

const LIST_MAX = 224; // about four rows
const ROOM_BELOW = 96; // the Start button and tab bar sit under the card

/** Dropdown for the Start Workout menu: pick a routine, then press Start routine. */
export function StartRoutinePicker({ routines, onStart, disabled = false }: { routines: Item[]; onStart: (id: string) => void; disabled?: boolean }) {
  const listId = useId();
  const field = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState({ up: true, max: LIST_MAX });
  const picked = routines.find((r) => r.id === chosen) ?? null;

  // Escape closes the list first; a second Escape reaches the card's own handler.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      setOpen(false);
      field.current?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  // Open upward when there is no room below, and keep the list inside the viewport.
  useLayoutEffect(() => {
    if (!open || !field.current) return;
    const rect = field.current.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - ROOM_BELOW;
    const above = rect.top - 8;
    const up = below < LIST_MAX && above > below;
    setPlace({ up, max: Math.max(120, Math.min(LIST_MAX, (up ? above : below) - 8)) });
  }, [open]);

  useEffect(() => {
    if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [open, active, listId]);

  const openList = () => {
    setActive(Math.max(0, routines.findIndex((r) => r.id === chosen)));
    setOpen(true);
  };
  const pick = (i: number) => {
    setChosen(routines[i].id);
    setOpen(false);
    field.current?.focus();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return openList();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((a) => Math.min(routines.length - 1, Math.max(0, a + step)));
    } else if (open && (e.key === "Home" || e.key === "End")) {
      e.preventDefault();
      setActive(e.key === "Home" ? 0 : routines.length - 1);
    } else if (open && e.key === "Tab") {
      setOpen(false);
    } else if (open && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      pick(active);
    }
  };

  return (
    <div>
      <p className="border-t border-border px-4 pb-1.5 pt-3 text-[11px] font-semibold uppercase tracking-wider text-muted">Or start a routine</p>
      <div className="relative mx-4 mb-3">
        <button
          ref={field}
          type="button"
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-label="Routine"
          aria-activedescendant={open ? `${listId}-${active}` : undefined}
          className={`flex min-h-[50px] w-full items-center gap-2 rounded-xl border px-3.5 text-left text-[15px] ${open ? "border-accent bg-bg" : "border-border bg-surface-2"}`}
          disabled={disabled}
          onClick={() => (open ? setOpen(false) : openList())}
          onKeyDown={onKeyDown}
        >
          <span className={`min-w-0 flex-1 truncate ${picked ? "font-semibold" : "text-muted"}`}>{picked ? picked.name : "Select a routine"}</span>
          <svg viewBox="0 0 24 24" className="size-[18px] flex-none text-muted" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d={open && place.up ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6"} />
          </svg>
        </button>
        {open && (
          <ul
            id={listId}
            role="listbox"
            aria-label="Routines"
            style={{ maxHeight: place.max }}
            className={`absolute inset-x-0 z-10 overflow-y-auto rounded-xl border border-border bg-bg shadow-lg ${place.up ? "bottom-full mb-1" : "top-full mt-1"}`}
          >
            {routines.map((r, i) => (
              <li
                key={r.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={r.id === chosen}
                className={`flex min-h-[52px] cursor-pointer items-center gap-2 border-t border-border px-3.5 py-2 first:border-t-0 ${i === active ? "bg-surface-2" : ""}`}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(i)}
              >
                <span className="min-w-0 flex-1 text-[15px]">
                  <span className="block truncate font-semibold">{r.name}</span>
                  <span className="block text-xs text-muted">
                    {r.exercises.length} {r.exercises.length === 1 ? "exercise" : "exercises"}
                  </span>
                </span>
                {r.id === chosen && (
                  <svg viewBox="0 0 24 24" className="size-[18px] flex-none" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M5 12l5 5 9-10" />
                  </svg>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <button type="button" className="btn-primary mx-4 mb-4 w-[calc(100%-2rem)] min-h-[48px] disabled:cursor-not-allowed disabled:opacity-40" disabled={!picked || disabled} onClick={() => picked && !disabled && onStart(picked.id)}>
        Start routine
      </button>
    </div>
  );
}
