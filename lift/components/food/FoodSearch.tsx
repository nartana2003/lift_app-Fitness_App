"use client";

import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { fmtNutrient, mealTotals, type PickedFood } from "@/lib/food/day";
import { loadFoods } from "@/lib/food/load";
import { userFoods } from "@/lib/food/log";
import { searchFoods } from "@/lib/food/search";
import type { Food, FoodFile } from "@/lib/food/types";
import type { MealRow, UserFoodRow } from "@/lib/offline/db";
import { Icon, Screen } from "./parts";

const MAX_RESULTS = 30;

/** The food database file: undefined while loading, null when it cannot be loaded. */
export function useFoodFile() {
  const [file, setFile] = useState<FoodFile | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    loadFoods().then((f) => live && setFile(f));
    return () => {
      live = false;
    };
  }, [attempt]);
  const retry = () => {
    setFile(undefined);
    setAttempt((n) => n + 1);
  };
  return { file, retry };
}

/** A row that opens the food. With `onLog` the plus logs it at once; with `onRemove` it can be taken off the list. */
function Result({ name, detail, onClick, onLog, onRemove }: { name: string; detail: string; onClick: () => void; onLog?: () => void; onRemove?: () => void }) {
  const plus = (
    <span className="grid size-9 shrink-0 place-items-center rounded-full bg-bg">
      <Icon name="plus" />
    </span>
  );
  return (
    <li className="flex items-center rounded-2xl bg-surface-2">
      <button type="button" className="flex min-w-0 flex-1 items-center gap-3 p-3 text-left" onClick={onClick}>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">{name}</span>
          <span className="block text-xs text-muted">{detail}</span>
        </span>
        {!onLog && plus}
      </button>
      {onRemove && (
        <button type="button" aria-label={`Remove ${name}`} className="grid size-11 shrink-0 place-items-center text-muted" onClick={onRemove}>
          <Icon name="trash" className="size-4" />
        </button>
      )}
      {onLog && (
        <button type="button" aria-label={`Log 1 serve of ${name}`} className="grid size-11 shrink-0 place-items-center pr-1" onClick={onLog}>
          {plus}
        </button>
      )}
    </li>
  );
}

export type SearchTab = "all" | "mine" | "saved";

const TABS: readonly { key: SearchTab; label: string }[] = [
  { key: "all", label: "All" },
  { key: "mine", label: "My foods" },
  { key: "saved", label: "Saved foods" },
];

const per100Detail = (f: Pick<Food, "per100">) => (f.per100.kcal === undefined ? "Calories not listed, per 100 g" : `${fmtNutrient("kcal", f.per100.kcal)}, 100 g`);

const mealDetail = (m: MealRow) => fmtNutrient("kcal", mealTotals(m).total.kcal);

/** Search of the food database and the user's own foods, with recently logged meals before anything is typed. */
export function FoodSearch({
  query,
  onQuery,
  file,
  onRetry,
  recent,
  onBack,
  onFood,
  onDish,
  onMeal,
  tab,
  onTab,
  onManual,
  onNewDish,
  onLog,
  onRemove,
  error,
}: {
  query: string;
  onQuery: (q: string) => void;
  file: FoodFile | null | undefined;
  onRetry: () => void;
  recent: MealRow[];
  onBack: () => void;
  onFood: (food: PickedFood) => void;
  onDish: (food: UserFoodRow) => void;
  onMeal: (meal: MealRow) => void;
  tab: SearchTab;
  onTab: (tab: SearchTab) => void;
  onManual: () => void;
  /** Absent while a meal or a dish is being built. */
  onNewDish?: () => void;
  /** Logs one serve of a saved food at once. Absent while a meal or a dish is being built. */
  onLog?: (food: UserFoodRow) => void;
  onRemove: (food: UserFoodRow) => void;
  /** Why the last log or remove failed, or "". */
  error: string;
}) {
  const [sources, setSources] = useState(false);
  const own = useLiveQuery(userFoods, [], []);
  const listed = own.filter((f) => (tab === "mine" ? f.kind === "manual" : f.kind !== "manual"));
  const all: (Food | UserFoodRow)[] = [...own, ...(file?.foods ?? [])];
  const typed = query.trim() !== "";
  const results = tab === "all" ? searchFoods(all, query).slice(0, MAX_RESULTS) : typed ? searchFoods<Food | UserFoodRow>(listed, query) : listed;

  if (sources) return <FoodSources file={file} onBack={() => setSources(false)} />;

  const row = (f: Food | UserFoodRow) => {
    if (!("kind" in f)) return <Result key={f.id} name={f.name} detail={per100Detail(f)} onClick={() => onFood(f)} />;
    const remove = tab === "all" ? undefined : () => onRemove(f);
    if (!f.per100)
      return <Result key={f.id} name={f.name} detail="Saved, 1 serve" onClick={() => onDish(f)} onLog={onLog && (() => onLog(f))} onRemove={remove} />;
    return (
      <Result
        key={f.id}
        name={f.name}
        detail={per100Detail({ per100: f.per100 })}
        onClick={() => onFood({ id: f.id, name: f.name, per100: f.per100!, units: f.units ?? undefined })}
        onRemove={remove}
      />
    );
  };

  return (
    <Screen
      title="Food database"
      onBack={onBack}
      footer={
        <>
          <button type="button" className="btn-ghost flex-1 px-2" onClick={onManual}>
            <Icon name="pencil" className="size-4" />
            Manual add
          </button>
          {onNewDish && (
            <button type="button" className="btn-ghost flex-1 px-2" onClick={onNewDish}>
              <Icon name="plus" className="size-4" />
              New dish
            </button>
          )}
        </>
      }
    >
      <div role="tablist" aria-label="Food lists" className="flex gap-5 border-b border-border">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={t.key === tab}
            className={`min-h-11 border-b-2 text-sm ${t.key === tab ? "border-accent font-bold" : "border-transparent text-muted"}`}
            onClick={() => onTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <label className="field flex items-center gap-2">
        <Icon name="search" className="size-5 shrink-0 text-muted" />
        <input
          type="search"
          aria-label="Search foods"
          placeholder="Search foods"
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent outline-none"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
        />
      </label>

      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}

      {file === null && (
        <div role="alert" className="space-y-2 text-sm">
          <p className="text-warn">The food database could not be loaded. Check your connection and try again.</p>
          <button type="button" className="btn-ghost" onClick={onRetry}>
            Try again
          </button>
        </div>
      )}
      {file === undefined && typed && <p className="text-sm text-muted">Loading the food database.</p>}

      {typed || tab !== "all" ? (
        <>
          {typed && <h3 className="font-bold">Results</h3>}
          {results.length === 0 && (file !== undefined || tab !== "all") && (
            <p className="text-sm text-muted">{typed ? "No foods found." : tab === "mine" ? "Foods you add by hand appear here." : "Saved meals and dishes appear here."}</p>
          )}
          <ul className="space-y-2">{results.map(row)}</ul>
        </>
      ) : (
        recent.length > 0 && (
          <>
            <h3 className="font-bold">Recently logged</h3>
            <ul className="space-y-2">
              {recent.map((m) => (
                <Result key={m.id} name={m.name} detail={mealDetail(m)} onClick={() => onMeal(m)} />
              ))}
            </ul>
          </>
        )
      )}

      <button type="button" className="min-h-11 w-full text-sm text-muted underline" onClick={() => setSources(true)}>
        About the food data
      </button>
    </Screen>
  );
}

/** Credit and licence of the food database, as its licence asks. */
function FoodSources({ file, onBack }: { file: FoodFile | null | undefined; onBack: () => void }) {
  return (
    <Screen title="About the food data" onBack={onBack}>
      {file ? (
        file.attribution.map((text) => (
          <p key={text} className="text-sm">
            {text.split(/(https?:\/\/[^\s),]+)/).map((part, i) =>
              i % 2 ? (
                <a key={i} href={part} target="_blank" rel="noreferrer" className="break-all underline">
                  {part}
                </a>
              ) : (
                part
              ),
            )}
          </p>
        ))
      ) : (
        <p className="text-sm text-muted">The food database is not loaded.</p>
      )}
      <p className="text-sm">
        <a href="/foods.LICENCE.txt" target="_blank" className="underline">
          Licence of the food file
        </a>
      </p>
      <p className="text-sm text-muted">Totals are estimates from food, not a test for a deficiency.</p>
    </Screen>
  );
}
