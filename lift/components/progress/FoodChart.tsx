"use client";

// The bar chart on Progress > Food and in its nutrient sheets: one bar a day, numbers up the
// side, the goal as a named dashed line, and today striped because it is not over.
import { chartScale, macroShares, type DayIntake } from "@/lib/food/trends";
import type { NutrientKey } from "@/lib/food/types";

const local = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d);
};

/** "29 Dec" */
export const shortDate = (date: string) => local(date).toLocaleDateString("en-AU", { day: "numeric", month: "short" });

/** "Tuesday 29 Dec", or "Today so far". */
export const dayName = (date: string, today: string) => (date === today ? "Today so far" : `${local(date).toLocaleDateString("en-US", { weekday: "long" })} ${shortDate(date)}`);

export function FoodChart({
  days,
  today,
  nutrient,
  line,
  lineLabel,
  dark,
  split,
  picked,
  onPick,
  label,
}: {
  days: readonly DayIntake[];
  today: string;
  nutrient: NutrientKey;
  line?: number;
  lineLabel: string;
  /** Which bars are black: the ones near the goal. */
  dark: (value: number) => boolean;
  /** Set to split each bar into macros, the first on top. */
  split?: readonly { key: "protein" | "carbs" | "fat"; bar: string }[];
  picked: string | null;
  onPick: (date: string | null) => void;
  label: string;
}) {
  const values = days.map((d) => d.totals.total[nutrient] ?? 0);
  const { top, ticks } = chartScale(values, line);
  const at = (v: number) => ({ bottom: `${(v / top) * 100}%` });
  return (
    <div role="group" aria-label={label} className="relative mb-10 ml-11 mt-4 h-36">
      {ticks.map((t) => (
        <div key={t} aria-hidden className="absolute inset-x-0 border-t border-border" style={at(t)}>
          <span className="absolute right-full mr-2 -translate-y-1/2 text-xs leading-none text-muted">{t.toLocaleString("en-US")}</span>
        </div>
      ))}
      <div className="absolute inset-0 -bottom-7 flex">
        {days.map((d, i) => {
          const isToday = d.date === today;
          const on = d.date === picked;
          const shares = split && macroShares(d.totals.total);
          const amount = d.foods === 0 ? "nothing logged" : d.totals.total[nutrient] === undefined ? "not listed" : Math.round(values[i] * 10) / 10;
          return (
            <button
              key={d.date}
              type="button"
              aria-label={`${dayName(d.date, today)}, ${amount.toLocaleString("en-US")}`}
              aria-pressed={on}
              disabled={d.foods === 0}
              className="group relative min-w-0 flex-1 pb-7"
              onClick={() => onPick(on ? null : d.date)}
            >
              <span className="flex h-full items-end justify-center">
                {values[i] > 0 && (
                  <span
                    className={`flex w-6 flex-col gap-0.5 overflow-hidden rounded-t transition-opacity ${isToday ? "hatch" : ""} ${picked && !on ? "opacity-30" : ""}`}
                    style={{ height: `${Math.max((values[i] / top) * 100, 3)}%` }}
                  >
                    {split && shares ? (
                      <>
                        {shares.other > 0 && <span className="bg-border" style={{ flexGrow: shares.other }} />}
                        {split.map(({ key, bar }) => shares[key] > 0 && <span key={key} className={bar} style={{ flexGrow: shares[key] }} />)}
                      </>
                    ) : (
                      <span className={`grow ${dark(values[i]) ? "bg-accent" : "bg-faint"}`} />
                    )}
                  </span>
                )}
              </span>
              <span className={`absolute inset-x-0 bottom-0 text-xs ${on ? "font-bold text-text" : "text-muted"} group-disabled:opacity-50`}>
                {isToday ? "Today" : local(d.date).toLocaleDateString("en-US", { weekday: "narrow" })}
              </span>
            </button>
          );
        })}
      </div>
      {line !== undefined && (
        <div aria-hidden className="pointer-events-none absolute inset-x-0 border-t-[1.5px] border-dashed border-muted" style={at(line)}>
          <span className="absolute right-full mr-2 -translate-y-1/2 text-right text-xs font-semibold leading-none">
            {lineLabel}
            <br />
            {line.toLocaleString("en-US")}
          </span>
        </div>
      )}
    </div>
  );
}

/** What the black bars and the striped one mean. */
export function ChartKey({ near, today }: { near?: string; today: boolean }) {
  return (
    <div className="flex gap-4 text-xs text-muted">
      {near && (
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-sm bg-accent" />
          {near}
        </span>
      )}
      {today && (
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="hatch size-2.5 rounded-sm bg-faint" />
          Today so far
        </span>
      )}
    </div>
  );
}
