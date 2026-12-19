"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type KeyboardCoordinateGetter,
  type PointerSensorOptions,
} from "@dnd-kit/core";
import { db, type PlannedDayRow } from "@/lib/offline/db";
import {
  clearDay,
  dayKey,
  isPastDay,
  markGymDay,
  moveDay,
  moveOptions,
  planDay,
  rescheduleDay,
  SKIP_LABEL,
  swapDays,
  undoSkip,
  unmarkGymDay,
  weekDays,
} from "@/lib/planner";
import { listRoutines, type Routine } from "@/lib/routines";
import { isCatchUpRoutine } from "@/lib/catchUp";
import { useSettings } from "@/lib/settings";
import { useToday } from "@/lib/useToday";
import { useSplit, type Split } from "@/lib/splits";
import { lastDoneByRoutine, nextRoutineForDay, routinesForDay, splitDayIds, type LastDone } from "@/lib/splitRoutines";
import { canDrag, dropAction, isGymDay } from "@/lib/autofill";
import { DayReminderTime, PANEL_ROW, RowTile } from "./DayReminderTime";

const DOW = ["S", "M", "T", "W", "T", "F", "S"];

/** Pointer travel (px) before a press on a planned day becomes a drag. */
const DRAG_START = 8;

const shortDay = (key: string) => new Date(key + "T00:00:00").toLocaleDateString(undefined, { weekday: "short" });

/**
 * Classes for one day circle (round, equal width and height, no box around it).
 * Monochrome: outlined when unmarked, solid black when a gym day, a heavier
 * ring for today, dashed outline for a valid drop target, muted when past.
 */
export function circleClass(s: {
  gym: boolean;
  isToday: boolean;
  isPast: boolean;
  open: boolean;
  target: boolean;
  over: boolean;
  dragging: boolean;
}): string {
  const base =
    "relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold select-none " +
    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
  let look: string;
  if (s.target) {
    look = `border-2 border-dashed border-accent text-text ${s.over ? "bg-surface-2" : "bg-transparent"}`;
  } else if (s.gym) {
    look = `border border-accent bg-accent text-accent-ink${s.isToday ? " ring-2 ring-accent ring-offset-2 ring-offset-bg" : ""}`;
  } else if (s.isToday) {
    look = "border-2 border-accent bg-surface-2 text-text";
  } else {
    look = `border ${s.open ? "border-accent" : "border-border"} bg-transparent text-text`;
  }
  const muted = s.isPast && !s.target ? " opacity-50" : "";
  const drag = s.dragging ? " opacity-40" : "";
  return `${base} ${look}${muted}${drag}`;
}

/**
 * LINK-03: routines to offer when planning a day. Each split day with linked
 * routines comes first, in split order, with its next routine (done longest
 * ago) first; every other routine follows in its existing order. With no
 * links there are no groups and `others` is the list as given.
 */
export function planChoices<R extends { id: string; created_at: string; kind?: "routine" | "mini"; split_day_id?: string | null }>(
  split: Pick<Split, "days">,
  routines: readonly R[],
  lastDone: LastDone = new Map(),
): { groups: { dayId: string; name: string; routines: R[] }[]; others: R[] } {
  const groups: { dayId: string; name: string; routines: R[] }[] = [];
  const ids = splitDayIds(split);
  const seen = new Set<string>();
  split.days.forEach((d, i) => {
    if (!d.id || seen.has(d.id)) return;
    seen.add(d.id);
    // Mini routines linked to the day are listed too (they are never picked automatically).
    const linked = routinesForDay(routines, d.id, { includeMini: true });
    if (linked.length === 0) return;
    const next = nextRoutineForDay(linked, d.id, lastDone);
    const ordered = next ? [next, ...linked.filter((r) => r.id !== next.id)] : linked;
    groups.push({ dayId: d.id, name: d.name.trim() || `Day ${i + 1}`, routines: ordered });
  });
  const others = routines.filter((r) => !r.split_day_id || !ids.has(r.split_day_id));
  return { groups, others };
}

/** The day cell under a screen point, if any. */
function dayAt(x: number, y: number): string | null {
  if (typeof document === "undefined" || typeof document.elementFromPoint !== "function") return null;
  const el = document.elementFromPoint(x, y);
  const cell = el?.closest<HTMLElement>("[data-day]");
  return cell?.dataset.day ?? null;
}

const longDay = (key: string) =>
  new Date(key + "T00:00:00").toLocaleDateString(undefined, { weekday: "long", day: "numeric" });

/**
 * Pointer drag (mouse, pen and touch). Same as dnd-kit's PointerSensor but,
 * like the old pointer-event drag, only a non-primary button is refused.
 */
class DayPointerSensor extends PointerSensor {
  static activators = [
    {
      eventName: "onPointerDown" as const,
      handler: ({ nativeEvent }: React.PointerEvent, { onActivation }: PointerSensorOptions) => {
        if (nativeEvent.button > 0) return false;
        onActivation?.({ event: nativeEvent });
        return true;
      },
    },
  ];
}

/** Pointer drags drop on the day under the pointer; keyboard drags on the closest day. */
const dayCollision: CollisionDetection = (args) => {
  if (!args.pointerCoordinates) return closestCenter(args);
  const key = dayAt(args.pointerCoordinates.x, args.pointerCoordinates.y);
  const c = key ? args.droppableContainers.find((x) => x.id === key) : undefined;
  return c ? [{ id: c.id, data: { droppableContainer: c, value: 0 } }] : [];
};

/** Left and right arrow keys jump the dragged day to the previous or next day. */
const dayKeys: KeyboardCoordinateGetter = (event, { context, currentCoordinates }) => {
  if (event.code !== "ArrowRight" && event.code !== "ArrowLeft") return undefined;
  const w = context.collisionRect?.width ?? 0;
  const h = context.collisionRect?.height ?? 0;
  const cur = currentCoordinates.x + w / 2;
  const rects = [...context.droppableRects.values()].sort((a, b) => a.left - b.left);
  const mid = (r: { left: number; width: number }) => r.left + r.width / 2;
  const next =
    event.code === "ArrowRight" ? rects.find((r) => mid(r) > cur + 1) : rects.reverse().find((r) => mid(r) < cur - 1);
  return next ? { x: mid(next) - w / 2, y: next.top + next.height / 2 - h / 2 } : undefined;
};

const KEYBOARD_CODES = {
  // Space picks a day up; Enter still opens the day panel.
  start: ["Space"],
  cancel: ["Escape"],
  end: ["Space", "Enter", "Tab"],
};

const ANNOUNCEMENTS: Announcements = {
  onDragStart: ({ active }) => `Picked up ${longDay(String(active.id))}.`,
  onDragOver: ({ over }) => (over ? `Over ${longDay(String(over.id))}.` : undefined),
  onDragEnd: ({ active, over }) =>
    over && over.id !== active.id ? `Dropped on ${longDay(String(over.id))}.` : "Dropped.",
  onDragCancel: () => "Drag cancelled.",
};

const INSTRUCTIONS = {
  draggable:
    "To move a planned day, press space, use the left and right arrow keys to choose a day, then press space to drop it, or escape to cancel.",
};

/** One text-only column of the day panel footer (44px+ tall). */
const FOOT_BTN = "min-h-11 text-[15px]";

const EMPTY: { routines: Routine[]; planRows: PlannedDayRow[] } = { routines: [], planRows: [] };

/** This week at a glance: plan a routine per day, or move it. */
export function WeekStrip() {
  const { weekStart } = useSettings();
  // Routines and plan rows load in one live query, so a planned day never shows
  // before its routine (e.g. the unmark confirm always has the routine's name).
  const { routines, planRows } = useLiveQuery(
    async () => {
      const [r, p] = await Promise.all([listRoutines(), db.planned_days.toArray()]);
      return { routines: r, planRows: p };
    },
    [],
    EMPTY,
  );
  // LINK-03: when each routine was last done, so the longest-ago linked routine goes first.
  const workoutRows = useLiveQuery(() => db.workouts.toArray(), [], []);
  const lastDone = lastDoneByRoutine(workoutRows);
  const [open, setOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [drag, setDrag] = useState<{ from: string; over: string | null } | null>(null);
  // DND-01: drag runs on @dnd-kit. A press becomes a drag after DRAG_START px;
  // dnd-kit then swallows the click the browser fires after the drop.
  const dndId = useId();
  const infoId = useId();
  const [infoOpen, setInfoOpen] = useState(false);
  const infoWrap = useRef<HTMLDivElement>(null);
  const infoBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!infoOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!infoWrap.current?.contains(e.target as Node)) setInfoOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setInfoOpen(false);
      infoBtn.current?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [infoOpen]);
  const sensors = useSensors(
    useSensor(DayPointerSensor, { activationConstraint: { distance: DRAG_START } }),
    useSensor(KeyboardSensor, { keyboardCodes: KEYBOARD_CODES, coordinateGetter: dayKeys }),
  );

  // Re-renders at midnight, so the days and "today" move on with the date.
  const today = useToday();
  const days = weekDays(weekStart);
  const plan = new Map(planRows.map((p) => [p.date, p]));
  const selected = open ? (plan.get(open) ?? null) : null;
  const nameOf = (id: string | null | undefined) => routines.find((r) => r.id === id)?.name ?? "Workout";
  const anyDraggable = days.some((d) => canDrag(plan.get(dayKey(d))));

  /** Drop a dragged day onto another: move it to a free day or swap two planned days. */
  async function reschedule(from: string, to: string) {
    const action = dropAction(from, to, plan, today);
    const src = plan.get(from);
    if (!action || !src?.routine_id) return;
    // Each helper writes both days in one transaction (no half-finished move or swap).
    if (action === "move") {
      if (!(await rescheduleDay(from, to))) return;
      setNotice(`Moved ${nameOf(src.routine_id)} to ${shortDay(to)}.`);
    } else {
      if (!(await swapDays(from, to))) return;
      setNotice(`Swapped ${shortDay(from)} and ${shortDay(to)}.`);
    }
    if (open === from || open === to) setOpen(null);
  }

  return (
    <section className="mt-5">
      <div ref={infoWrap} className="relative flex items-center gap-1">
        <h2 className="text-lg font-bold mb-2">Weekly Plan</h2>
        <button
          ref={infoBtn}
          type="button"
          aria-label="About Weekly Plan"
          aria-expanded={infoOpen}
          aria-controls={infoId}
          onClick={() => setInfoOpen((o) => !o)}
          className="relative -top-1 -m-[13px] p-[13px] text-muted"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 11v5" />
            <path d="M12 8h.01" />
          </svg>
        </button>
        {infoOpen && (
          <div
            id={infoId}
            role="note"
            className="absolute left-0 top-full z-20 -mt-1 max-w-xs rounded-xl border border-border bg-surface p-3 text-sm shadow-md"
          >
            Plan your training by date. Tap a day to pick a routine and set a reminder, or drag a planned day to move it.
          </div>
        )}
      </div>
      <DndContext
        id={dndId}
        sensors={sensors}
        collisionDetection={dayCollision}
        accessibility={{ announcements: ANNOUNCEMENTS, screenReaderInstructions: INSTRUCTIONS }}
        onDragStart={({ active }) => setDrag({ from: String(active.id), over: null })}
        onDragOver={({ active, over }) => setDrag({ from: String(active.id), over: over ? String(over.id) : null })}
        onDragEnd={({ active, over }) => {
          setDrag(null);
          if (over) void reschedule(String(active.id), String(over.id));
        }}
        onDragCancel={() => setDrag(null)}
      >
        <ul className="grid grid-cols-7 gap-1">
          {days.map((d) => {
            const k = dayKey(d);
            const p = plan.get(k);
            const isToday = k === today;
            const routine = p?.routine_id ? routines.find((r) => r.id === p.routine_id) : undefined;
            const draggable = canDrag(p);
            const dragging = drag?.from === k;
            const target = drag && drag.from !== k ? dropAction(drag.from, k, plan, today) : null;
            const gym = isGymDay(p);
            const isPast = k < today;
            const longName = `${d.toLocaleDateString(undefined, { weekday: "long" })} ${d.getDate()}`;
            const state = gym
              ? "gym day, tap to change"
              : p?.status === "skipped"
                ? "skipped, tap to change"
                : p?.status === "moved"
                  ? "moved, tap to change"
                  : isPast
                    ? "not a gym day"
                    : "not a gym day, tap to mark";
            return (
              <li key={k} className="flex justify-center pt-4 pb-5">
                <DayCircle
                  day={k}
                  draggable={draggable}
                  label={`${longName}, ${state}`}
                  pressed={gym}
                  onClick={() => {
                    if (open === k) {
                      setOpen(null);
                      return;
                    }
                    setOpen(k);
                    // Tapping an unmarked date from today on marks it as a gym day.
                    // A failed write leaves the date unmarked (the live query shows the truth),
                    // so it is caught here rather than left as an unhandled rejection.
                    if (!p && !isPast) markGymDay(k).catch(() => {});
                  }}
                  className={circleClass({
                    gym,
                    isToday,
                    isPast,
                    open: open === k,
                    target: !!target,
                    over: !!target && drag?.over === k,
                    dragging,
                  })}
                >
                  {/* Weekday letter above and status marker below sit outside the circle. */}
                  <span aria-hidden className="pointer-events-none absolute -top-4 left-1/2 -translate-x-1/2 text-[10px] font-normal leading-3 text-muted">
                    {DOW[d.getDay()]}
                  </span>
                  <span>{d.getDate()}</span>
                  <span aria-hidden className="pointer-events-none absolute -bottom-5 left-1/2 h-4 -translate-x-1/2 text-[13px] font-normal leading-4 text-text">
                    {p?.status === "done" ? "✓" : p?.status === "skipped" ? "–" : p?.status === "moved" ? "→" : routine ? "•" : ""}
                  </span>
                </DayCircle>
              </li>
            );
          })}
        </ul>
      </DndContext>

      {anyDraggable && !drag && <p className="mt-1 text-[11px] text-muted">Drag a planned day to move it.</p>}
      {drag && (
        <p className="mt-1 text-[11px] text-muted">
          {drag.over && drag.over !== drag.from && dropAction(drag.from, drag.over, plan, today)
            ? `Drop to ${dropAction(drag.from, drag.over, plan, today) === "swap" ? "swap with" : "move to"} ${shortDay(drag.over)}`
            : "Drop on a free day, or on a planned day to swap"}
        </p>
      )}
      <p role="status" aria-live="polite" className="mt-1 text-xs text-muted empty:hidden">
        {notice}
      </p>

      {open && (
        <DayPanel
          date={open}
          row={selected}
          routines={routines}
          lastDone={lastDone}
          plan={plan}
          days={days}
          onClose={() => setOpen(null)}
        />
      )}
    </section>
  );
}

/** One round day tile: a drop target always, draggable only when a routine is planned on it. */
function DayCircle({
  day,
  draggable,
  label,
  pressed,
  className,
  onClick,
  children,
}: {
  day: string;
  draggable: boolean;
  label: string;
  pressed: boolean;
  className: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  const drag = useDraggable({ id: day, disabled: !draggable });
  const drop = useDroppable({ id: day });
  return (
    <button
      ref={(el) => {
        drag.setNodeRef(el);
        drop.setNodeRef(el);
      }}
      data-day={day}
      aria-label={label}
      aria-pressed={pressed}
      aria-describedby={draggable ? drag.attributes["aria-describedby"] : undefined}
      style={draggable ? { touchAction: "pan-y" } : undefined}
      {...drag.listeners}
      onClick={onClick}
      className={className}
    >
      {children}
    </button>
  );
}

function Chevron() {
  return (
    <svg viewBox="0 0 24 24" className="size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

const countLabel = (r: Routine) => `${r.exercises.length} ${r.exercises.length === 1 ? "exercise" : "exercises"}`;

/** Flat dimmed card to pick a routine: tap outside or press Escape to close. */
function RoutinePicker({
  choices,
  all,
  currentId,
  onPick,
  onClose,
}: {
  choices: ReturnType<typeof planChoices<Routine>>;
  all: Routine[];
  currentId: string | undefined;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  // Move focus into the card: the current pick, else the first routine.
  useEffect(() => {
    const els = card.current?.querySelectorAll<HTMLButtonElement>("button");
    (card.current?.querySelector<HTMLButtonElement>("button[aria-current]") ?? els?.[0])?.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const label = (text: string) => (
    <p className="border-t border-border px-4 pb-1 pt-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted">{text}</p>
  );
  const item = (r: Routine) => (
    <button key={r.id} type="button" className={`${PANEL_ROW} justify-between ${r.id === currentId ? "font-semibold" : ""}`} aria-current={r.id === currentId ? "true" : undefined} onClick={() => onPick(r.id)}>
      <span className="min-w-0">
        <span className="block truncate">{r.name}</span>
        <span className="block text-xs font-normal text-muted">{countLabel(r)}</span>
      </span>
      {r.id === currentId && (
        <svg viewBox="0 0 24 24" className="size-5 shrink-0" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M5 12l5 5 9-10" />
        </svg>
      )}
    </button>
  );

  return (
    <div
      data-testid="routine-backdrop"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={card} role="dialog" aria-label="Select a routine" className="card max-h-[70vh] w-full max-w-md overflow-y-auto overflow-x-hidden">
        {choices.groups.length === 0 ? (
          <>
            {label("Select a routine")}
            {all.map(item)}
          </>
        ) : (
          <>
            {choices.groups.map((g) => (
              <div key={g.dayId}>
                {label(g.name)}
                {g.routines.map(item)}
              </div>
            ))}
            {choices.others.length > 0 && (
              <div>
                {label("Other routines")}
                {choices.others.map(item)}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function DayPanel({
  date,
  row,
  routines,
  lastDone,
  plan,
  days,
  onClose,
}: {
  date: string;
  row: PlannedDayRow | null;
  routines: Routine[];
  lastDone?: LastDone;
  plan: Map<string, PlannedDayRow>;
  days: Date[];
  onClose: () => void;
}) {
  const split = useSplit();
  // Catch-up copies belong to their planned day, so the picker leaves them out.
  const pickable = routines.filter((r) => !isCatchUpRoutine(r.name));
  const choices = planChoices(split, pickable, lastDone);
  const [moving, setMoving] = useState(false);
  const [picking, setPicking] = useState(false);
  const label = new Date(date + "T00:00:00").toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" });
  const routine = row?.routine_id ? routines.find((r) => r.id === row.routine_id) : undefined;
  const options = moveOptions(days, plan, date);
  // The reminder row (hidden unless notifications are on and the day is planned).
  const reminder = row && <DayReminderTime date={date} row={row} />;
  const closePicker = useCallback(() => setPicking(false), []);
  // Focus goes back to the Routine row when the card closes.
  const rowRef = useRef<HTMLButtonElement>(null);
  const wasPicking = useRef(false);
  useEffect(() => {
    if (wasPicking.current && !picking) rowRef.current?.focus();
    wasPicking.current = picking;
  }, [picking]);
  // Only a planned day (or a date with no routine yet) can change its routine.
  const canPick = !routine || row?.status === "planned";

  // A past date can no longer be planned or changed (planDay refuses it).
  const past = isPastDay(date);

  const routineRow = past ? (
    routine ? null : <p className="border-t border-border px-4 py-3 text-sm text-muted">Past day</p>
  ) : routine ? (
    canPick ? (
      <button ref={rowRef} type="button" className={`${PANEL_ROW} justify-between`} aria-haspopup="dialog" onClick={() => setPicking(true)}>
        <span className="flex min-w-0 items-center gap-2.5">
          <RowTile path="M4 8h13l-3-3M20 16H7l3 3" />
          <span className="font-semibold">Change routine</span>
        </span>
        <span className="text-muted">
          <Chevron />
        </span>
      </button>
    ) : null
  ) : routines.length === 0 ? (
    <p className="border-t border-border px-4 py-3 text-sm text-muted">Create a routine first, then plan it on a day.</p>
  ) : (
    <button ref={rowRef} type="button" className={`${PANEL_ROW} justify-between`} aria-haspopup="dialog" onClick={() => setPicking(true)}>
      <span className="flex min-w-0 items-center gap-2.5">
        <RowTile path="M6.5 6.5v11M17.5 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11" />
        <span>
          <span className="block font-semibold">Routine</span>
          <span className="block text-xs text-muted">Choose what you will train</span>
        </span>
      </span>
      <span className="shrink-0 text-muted">
        <Chevron />
      </span>
    </button>
  );

  // Footer buttons: Move day or Undo, then Clear day (or Remove from plan on an empty day).
  const footer: { text: string; aria?: string; bad?: boolean; run: () => void }[] = [];
  if (routine && row?.status === "planned") footer.push({ text: "Move day", run: () => setMoving(true) });
  if (routine && (row?.status === "skipped" || row?.status === "moved")) footer.push({ text: "Undo", run: () => void undoSkip(date) });
  if (routine && row?.status !== "done") footer.push({ text: "Clear day", aria: "Clear this day", bad: true, run: () => void clearDay(date) });
  if (!routine && row?.status === "planned") footer.push({ text: "Remove from plan", bad: true, run: () => void unmarkGymDay(date) });

  return (
    <div className="card mt-2 overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-4 pb-3 pt-3.5">
        <div className="min-w-0">
          <p className="truncate text-lg font-bold">{routine ? routine.name : label}</p>
          <p className="truncate text-[13px] text-muted">{routine ? `${label} · ${countLabel(routine)}` : "No routine yet"}</p>
        </div>
        <button
          className="size-8 shrink-0 rounded-full bg-surface-2 grid place-items-center text-muted"
          onClick={onClose}
          aria-label="Close"
        >
          <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden>
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>

      {row?.status === "done" && <p className="px-4 pb-2 text-sm text-muted">Trained ✓</p>}
      {row?.status === "skipped" && (
        <p className="px-4 pb-2 text-sm text-muted">
          Skipped · {SKIP_LABEL[row.skip_reason ?? "other"]}
          {row.skip_note ? ` — ${row.skip_note}` : ""}
        </p>
      )}
      {row?.status === "moved" && (
        <p className="px-4 pb-2 text-sm text-muted">
          Moved to {new Date(row.moved_to + "T00:00:00").toLocaleDateString(undefined, { weekday: "short" })}
          {row.skip_reason ? ` · ${SKIP_LABEL[row.skip_reason]}` : ""}
        </p>
      )}

      {moving ? (
        <div className="space-y-2 border-t border-border px-4 py-3">
          <p className="text-sm font-medium">Move to which day?</p>
          {options.length === 0 ? (
            <p className="text-sm text-muted">No free days left this week.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {options.map((d) => (
                <button
                  key={dayKey(d)}
                  className="chip text-xs"
                  onClick={async () => {
                    await moveDay(date, dayKey(d));
                    onClose();
                  }}
                >
                  Move to {d.toLocaleDateString(undefined, { weekday: "short" })}
                </button>
              ))}
            </div>
          )}
          <button className="btn-ghost w-full py-2 text-sm" onClick={() => setMoving(false)}>Back</button>
        </div>
      ) : (
        <>
          {routineRow}
          {reminder}
          {footer.length > 0 && (
            <div className="grid auto-cols-fr grid-flow-col gap-2 border-t border-border px-4 pb-4 pt-3">
              {footer.map((f) => (
                <button key={f.text} type="button" aria-label={f.aria} className={`btn-ghost ${FOOT_BTN} ${f.bad ? "text-bad" : ""}`} onClick={f.run}>
                  {f.text}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {picking && (
        <RoutinePicker
          choices={choices}
          all={pickable}
          currentId={routine?.id}
          onPick={(id) => {
            void planDay(date, id);
            setPicking(false);
          }}
          onClose={closePicker}
        />
      )}
    </div>
  );
}
