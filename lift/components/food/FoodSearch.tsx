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

function Result({ name, detail, onClick }: { name: string; detail: string; onClick: () => void }) {
  return (
    <li>
      <button type="button" className="flex w-full items-center gap-3 rounded-2xl bg-surface-2 p-3 text-left" onClick={onClick}>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">{name}</span>
          <span className="block text-xs text-muted">{detail}</span>
        </span>
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-bg">
          <Icon name="plus" />
        </span>
      </button>
    </li>
  );
}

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
}) {
  const [sources, setSources] = useState(false);
  const own = useLiveQuery(userFoods, [], []);
  const all: (Food | UserFoodRow)[] = [...own, ...(file?.foods ?? [])];
  const typed = query.trim() !== "";
  const results = searchFoods(all, query).slice(0, MAX_RESULTS);

  if (sources) return <FoodSources file={file} onBack={() => setSources(false)} />;

  return (
    <Screen title="Food database" onBack={onBack}>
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

      {file === null && (
        <div role="alert" className="space-y-2 text-sm">
          <p className="text-warn">The food database could not be loaded. Check your connection and try again.</p>
          <button type="button" className="btn-ghost" onClick={onRetry}>
            Try again
          </button>
        </div>
      )}
      {file === undefined && typed && <p className="text-sm text-muted">Loading the food database.</p>}

      {typed ? (
        <>
          <h3 className="font-bold">Results</h3>
          {results.length === 0 && file !== undefined && <p className="text-sm text-muted">No foods found.</p>}
          <ul className="space-y-2">
            {results.map((f) =>
              "kind" in f ? (
                f.per100 ? (
                  <Result key={f.id} name={f.name} detail={per100Detail({ per100: f.per100 })} onClick={() => onFood({ id: f.id, name: f.name, per100: f.per100!, units: f.units ?? undefined })} />
                ) : (
                  <Result key={f.id} name={f.name} detail="Saved, 1 serve" onClick={() => onDish(f)} />
                )
              ) : (
                <Result key={f.id} name={f.name} detail={per100Detail(f)} onClick={() => onFood(f)} />
              ),
            )}
          </ul>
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
