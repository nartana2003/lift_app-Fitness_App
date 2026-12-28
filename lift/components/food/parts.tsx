"use client";

// Pieces shared by the Food screens.
import { useEffect, useRef, useState } from "react";
import { fmtNutrient, NUTRIENT_LABEL } from "@/lib/food/day";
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
export function Ring({ fraction, size, stroke, children }: { fraction: number; size: number; stroke: number; children?: React.ReactNode }) {
  const r = (size - stroke) / 2;
  const length = 2 * Math.PI * r;
  const part = Math.min(Math.max(fraction, 0), 1);
  return (
    <span className="relative inline-grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="stroke-surface-2" />
        {part > 0 && (
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="stroke-accent" strokeDasharray={`${part * length} ${length}`} />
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
