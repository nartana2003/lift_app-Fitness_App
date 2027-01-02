"use client";

// Pieces shared by the Food screens.
import { useEffect, useRef, useState } from "react";
import { fmtNutrient, fmtValue, NUTRIENT_LABEL } from "@/lib/food/day";
import type { Totals } from "@/lib/food/maths";
import type { NutrientKey } from "@/lib/food/types";

const PATHS = {
  back: <path d="M15 18l-6-6 6-6" />,
  chevron: <path d="m9 5 7 7-7 7" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </>
  ),
  dots: (
    <g fill="currentColor" stroke="none">
      <circle cx="12" cy="5.5" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="12" cy="18.5" r="1.6" />
    </g>
  ),
  calendar: <path d="M4 6h16v14H4zM4 10h16M8 3v5M16 3v5" />,
  copy: <path d="M9 9h11v11H9zM5 15H4V4h11v1" />,
  trash: <path d="M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13" />,
  bookmark: <path d="M7 4h10v16l-5-3.5L7 20Z" />,
  camera: (
    <>
      <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M6 11a6 6 0 0 0 12 0M12 17v4" />
    </>
  ),
  pencil: <path d="M4 20h4L19 9l-4-4L4 16Z" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  send: <path d="M12 19V5M6 11l6-6 6 6" />,
  stop: <path d="M7 7h10v10H7z" />,
  barcode: <path d="M4 6v12M8 6v12M11 6v12M15 6v12M20 6v12" />,
};

export function Icon({ name, className = "size-5" }: { name: keyof typeof PATHS; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {PATHS[name]}
    </svg>
  );
}

export const roundButton = "grid size-11 shrink-0 place-items-center rounded-full bg-surface-2";

/** A full screen over the Food tab (and its tab bar): header, scrolling body, footer. */
export function Screen({
  title,
  onBack,
  right,
  footer,
  children,
}: {
  title: string;
  onBack: () => void;
  right?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
    };
  }, []);
  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-[50] bg-bg">
      <div className="mx-auto flex h-full max-w-lg flex-col">
        <header className="pt-safe flex items-center gap-3 px-4 pb-2">
          <button type="button" className={roundButton} aria-label="Back" onClick={onBack}>
            <Icon name="back" />
          </button>
          <h2 className="min-w-0 flex-1 truncate text-center font-bold">{title}</h2>
          {right ?? <span className="size-11 shrink-0" />}
        </header>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-4 pt-1 break-words">{children}</div>
        {footer && <div className="pb-safe flex gap-2 px-4 pt-3">{footer}</div>}
      </div>
    </div>
  );
}

/** A progress ring; `fraction` above 1 draws as full. */
export function Ring({ fraction, size, stroke, round, children }: { fraction: number; size: number; stroke: number; round?: boolean; children?: React.ReactNode }) {
  const r = (size - stroke) / 2;
  const length = 2 * Math.PI * r;
  const part = Math.min(Math.max(fraction, 0), 1);
  return (
    <span className="relative inline-grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="stroke-surface-2" />
        {part > 0 && (
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="stroke-accent" strokeLinecap={round ? "round" : undefined} strokeDasharray={`${part * length} ${length}`} />
        )}
      </svg>
      <span className="relative">{children}</span>
    </span>
  );
}

/** How many foods had no value for a nutrient, or "" when all did (or none did: the value says so). */
export function missingNote(totals: Totals, key: NutrientKey): string {
  const n = totals.notListed[key];
  if (!n || totals.total[key] === undefined) return "";
  return `${n} ${n === 1 ? "food" : "foods"} not listed`;
}

/** A nutrient's total as shown. With no food at all it is a true zero, not "Not listed". */
export const shownTotal = (totals: Totals, key: NutrientKey, foods: number) => totals.total[key] ?? (foods === 0 ? 0 : undefined);

export function NutrientCard({ totals, k, foods }: { totals: Totals; k: NutrientKey; foods: number }) {
  const note = missingNote(totals, k);
  return (
    <div className="card min-w-0 rounded-xl p-3">
      <p className="truncate text-xs text-muted">{NUTRIENT_LABEL[k]}</p>
      <p className="font-bold">{fmtNutrient(k, shownTotal(totals, k, foods))}</p>
      {note && <p className="text-[11px] leading-tight text-muted">{note}</p>}
    </div>
  );
}

/** The picture inside a nutrient's ring: a drawing for the macros, a short symbol for the rest. */
const NUTRIENT_DRAWINGS: Partial<Record<NutrientKey, React.ReactNode>> = {
  protein: <path d="M14.5 3.5a6 6 0 0 1 2 10c-2 1.5-4 .5-5.5 2l-1.5 1.5-4-4L7 11.5c1.5-1.5.5-3.5 2-5.5a6 6 0 0 1 5.5-2.5ZM7.5 15 5 17.5M5 17.5a1.8 1.8 0 1 0-1.5 2.7 1.8 1.8 0 1 0 2.8-1.4Z" />,
  carbs: <path d="M12 21V8M12 8c-2-1-2-4 0-5 2 1 2 4 0 5ZM12 13c-3 0-5-2-5-5 3 0 5 2 5 5Zm0 0c3 0 5-2 5-5-3 0-5 2-5 5Zm0 5c-3 0-5-2-5-5 3 0 5 2 5 5Zm0 0c3 0 5-2 5-5-3 0-5 2-5 5Z" />,
  fat: <path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11Z" />,
  fibre: <path d="M5 19C5 9 11 5 20 4c0 10-5 15-13 15M5 20l9-10" />,
  sugar: <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9ZM4 7.5l8 4.5 8-4.5M12 12v9" />,
  sodium: <path d="M8 9h8l1 12H7ZM8 9a4 4 0 0 1 8 0M11 6.5h.01M13 6.5h.01" />,
};
const NUTRIENT_SYMBOL: Partial<Record<NutrientKey, string>> = {
  iron: "Fe",
  b12: "B12",
  copper: "Cu",
  zinc: "Zn",
  calcium: "Ca",
  magnesium: "Mg",
  folate: "B9",
  vitaminC: "C",
  iodine: "I",
  selenium: "Se",
  vitaminA: "A",
  potassium: "K",
  omega3: "O3",
};

export function NutrientRing({ k, fraction, size, stroke }: { k: NutrientKey; fraction: number; size: number; stroke: number }) {
  return (
    <Ring fraction={fraction} size={size} stroke={stroke} round>
      <span aria-hidden className="text-sm font-semibold">
        {NUTRIENT_DRAWINGS[k] ? (
          <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
            {NUTRIENT_DRAWINGS[k]}
          </svg>
        ) : (
          NUTRIENT_SYMBOL[k]
        )}
      </span>
    </Ring>
  );
}

/**
 * A day card: what is left of the target (or the total with none), over its ring.
 * With a target, a tap switches it to what was eaten out of the target.
 */
export function RingCard({
  totals,
  k,
  foods,
  target,
  eaten,
  onSwitch,
}: {
  totals: Totals;
  k: NutrientKey;
  foods: number;
  target: number | undefined;
  eaten: boolean;
  onSwitch: () => void;
}) {
  const total = shownTotal(totals, k, foods);
  const note = missingNote(totals, k);
  const left = target !== undefined && total !== undefined ? target - total : undefined;
  const out = `/ ${fmtNutrient(k, target)}`;
  // Long amounts (sodium, potassium) are set smaller, so the card keeps one line and its height.
  const long = fmtValue(k, total).length + out.length > 12;
  const body = (
    <>
      {left !== undefined && eaten ? (
        <span className={`block whitespace-nowrap font-bold leading-6 ${long ? "text-[13px] tracking-tight" : ""}`}>
          {fmtValue(k, total)} <span className={`font-normal text-muted ${long ? "text-[10px]" : "text-xs"}`}>{out}</span>
        </span>
      ) : (
        <span className="block font-bold">{fmtNutrient(k, left === undefined ? total : Math.abs(left))}</span>
      )}
      <span className={`block truncate text-muted ${left !== undefined && eaten ? "text-[11px] leading-4 tracking-tighter" : "text-xs"}`}>
        {left !== undefined && eaten ? NUTRIENT_LABEL[k].replace("Vitamin B", "Vit. B") : NUTRIENT_LABEL[k]}
        {left === undefined ? "" : eaten ? " eaten" : left < 0 ? " over" : " left"}
      </span>
      <span className="mt-2 flex justify-center">
        <NutrientRing k={k} fraction={target ? (total ?? 0) / target : 0} size={72} stroke={6} />
      </span>
      {note && <span className="mt-1 block text-[11px] leading-tight text-muted">{note}</span>}
    </>
  );
  const card = "card min-w-0 rounded-xl px-2.5 py-3";
  if (left === undefined) return <div className={card}>{body}</div>;
  return (
    <button type="button" className={`${card} flex flex-col items-stretch text-left`} onClick={onSwitch}>
      {body}
    </button>
  );
}

/** Cards in threes, swiped sideways, with a dot for each page. */
export function SwipePages({ pages, right }: { pages: React.ReactNode[]; right?: React.ReactNode }) {
  const [page, setPage] = useState(0);
  const row = useRef<HTMLDivElement>(null);
  return (
    <div>
      <div
        ref={row}
        className="no-scrollbar flex snap-x snap-mandatory overflow-x-auto"
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.clientWidth) setPage(Math.round(el.scrollLeft / el.clientWidth));
        }}
      >
        {pages.map((content, i) => (
          <div key={i} className="grid w-full shrink-0 snap-start grid-cols-3 content-start gap-2">
            {content}
          </div>
        ))}
      </div>
      <div className="flex min-h-11 items-center justify-between gap-2">
        <div className="flex">
          {pages.map((_, i) => (
            <button
              key={i}
              type="button"
              aria-label={`Page ${i + 1} of ${pages.length}`}
              aria-current={i === page}
              className="grid h-11 w-5 place-items-center"
              onClick={() => {
                setPage(i);
                const el = row.current;
                el?.scrollTo?.({ left: i * el.clientWidth, behavior: "smooth" });
              }}
            >
              <span className={`size-2 rounded-full ${i === page ? "bg-accent" : "bg-border"}`} />
            </button>
          ))}
        </div>
        {right}
      </div>
    </div>
  );
}

/** Splits a list into pages of three. */
export function threes<T>(list: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += 3) out.push(list.slice(i, i + 3));
  return out;
}

/** Picks the day a food or a meal is copied to, starting on today. */
export function DaySheet({
  title,
  action,
  panel,
  today,
  disabled,
  onClose,
  onPick,
}: {
  title: string;
  /** What the button says. */
  action: string;
  panel: React.Ref<HTMLDivElement>;
  today: string;
  disabled: boolean;
  onClose: () => void;
  onPick: (date: string) => void;
}) {
  const [day, setDay] = useState(today);
  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-[60] flex items-end bg-black/40" onClick={onClose}>
      <div ref={panel} className="pb-safe mx-auto w-full max-w-lg space-y-3 rounded-t-2xl bg-bg px-4 pt-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold">{title}</h2>
          <button type="button" aria-label="Close" className={roundButton} onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <label className="block">
          <span className="mb-1 block text-xs text-muted">Day</span>
          <input type="date" max={today} className="field min-w-0 appearance-none" value={day} onChange={(e) => setDay(e.target.value)} />
        </label>
        <button type="button" className="btn-primary w-full" disabled={disabled || !day || day > today} onClick={() => onPick(day)}>
          {action}
        </button>
      </div>
    </div>
  );
}
