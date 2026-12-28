"use client";

import { describeAmount, fmtNutrient, foodCount, mealTotals, NUTRIENT_LABEL, type MealDraft } from "@/lib/food/day";
import { nutrientsFor } from "@/lib/food/maths";
import type { NutrientKey, VitaminOrMineral } from "@/lib/food/types";
import { Icon, NutrientCard, Screen, SwipePages, threes } from "./parts";

const MAX_SERVES = 100;

export const whenLabel = (date: string, eatenAt: string, today: string) => {
  const time = new Date(eatenAt).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" });
  if (date === today) return time;
  return `${new Date(`${date}T12:00:00`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric" })}, ${time}`;
};

/** Check and log a new meal, or edit a logged one. Nothing is stored until a button says so. */
export function CheckMeal({
  draft,
  today,
  tracked,
  busy,
  error,
  onChange,
  onBack,
  onAdd,
  onIngredient,
  onSave,
  onDelete,
  onAgain,
  saved,
  onBookmark,
  photo,
  missing,
  onFix,
}: {
  draft: MealDraft;
  today: string;
  tracked: VitaminOrMineral[];
  busy: boolean;
  error: string;
  onChange: (draft: MealDraft) => void;
  onBack: () => void;
  onAdd: () => void;
  onIngredient: (index: number) => void;
  onSave: () => void;
  onDelete: () => void;
  onAgain: () => void;
  /** This meal as it is now is in Saved foods. */
  saved: boolean;
  onBookmark: () => void;
  photo?: React.ReactNode;
  /** Foods the photo or the words held that matched nothing in the database. */
  missing: string[];
  onFix: () => void;
}) {
  const totals = mealTotals(draft);
  const foods = foodCount([draft]);
  const empty = draft.ingredients.length === 0;
  const off = busy || empty || !draft.name.trim();
  const keys: NutrientKey[] = ["protein", "carbs", "fat", "fibre", "sugar", "sodium", ...tracked];
  const step = (by: number) => onChange({ ...draft, serves: Math.min(MAX_SERVES, Math.max(0.5, draft.serves + by)) });

  return (
    <Screen
      title={draft.id ? "Edit meal" : "Check and log"}
      onBack={onBack}
      footer={
        draft.id ? (
          <>
            <button type="button" className="btn-ghost flex-1 px-2 text-bad" disabled={busy} onClick={onDelete}>
              Delete
            </button>
            <button type="button" className="btn-ghost flex-1 px-2" disabled={off} onClick={onAgain}>
              Log again
            </button>
            <button type="button" className="btn-primary flex-1 px-2" disabled={off} onClick={onSave}>
              Save
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn-ghost flex-1" disabled={busy || empty} onClick={onFix}>
              Fix it
            </button>
            <button type="button" className="btn-primary flex-1" disabled={off} onClick={onSave}>
              Log it
            </button>
          </>
        )
      }
    >
      {photo}
      <div className="flex items-center gap-2">
        <button type="button" aria-label="Save to Saved foods" aria-pressed={saved} className="grid size-11 shrink-0 place-items-center disabled:opacity-50" disabled={off} onClick={onBookmark}>
          <Icon name="bookmark" className={`size-5 ${saved ? "fill-current" : ""}`} />
        </button>
        <p className="w-fit rounded-full bg-surface-2 px-3 py-1 text-xs">{whenLabel(draft.date, draft.eaten_at, today)}</p>
      </div>
      <textarea
        aria-label="Meal name"
        rows={2}
        maxLength={200}
        className="field resize-none font-bold"
        value={draft.name}
        onChange={(e) => onChange({ ...draft, name: e.target.value.replace(/\n/g, " "), named: true })}
      />
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-semibold">Serves</span>
        <div className="card flex items-center rounded-full">
          <button type="button" aria-label="Fewer serves" className="grid size-11 place-items-center" disabled={draft.serves <= 0.5} onClick={() => step(-0.5)}>
            <Icon name="minus" />
          </button>
          <output aria-label="Serves" className="min-w-8 text-center font-semibold">
            {draft.serves}
          </output>
          <button type="button" aria-label="More serves" className="grid size-11 place-items-center" disabled={draft.serves >= MAX_SERVES} onClick={() => step(0.5)}>
            <Icon name="plus" />
          </button>
        </div>
      </div>
      <NutrientCard totals={totals} k="kcal" foods={foods} />
      <SwipePages
        pages={threes(keys).map((page) => page.map((k) => <NutrientCard key={k} totals={totals} k={k} foods={foods} />))}
      />
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-bold">Ingredients</h3>
        <button type="button" className="flex min-h-11 items-center gap-1 text-sm font-semibold" onClick={onAdd}>
          <Icon name="plus" className="size-4" />
          Add more
        </button>
      </div>
      {empty && <p className="text-sm text-muted">Add at least one food to {draft.id ? "save" : "log"} this meal.</p>}
      {missing.length > 0 && (
        <p role="status" className="text-sm text-warn">
          Not in the food database, so not counted: {missing.join(", ")}. Use Add more, then Manual add.
        </p>
      )}
      <ul className="divide-y divide-border">
        {draft.ingredients.map((ing, i) => (
          <li key={i}>
            <button type="button" className="flex min-h-12 w-full items-center gap-3 py-2 text-left" onClick={() => onIngredient(i)}>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">{ing.name}</span>
                <span className="block text-xs text-muted">
                  {describeAmount(ing)}
                  {ing.rough ? ", rough guess" : ""}, {NUTRIENT_LABEL.kcal.toLowerCase()} {fmtNutrient("kcal", nutrientsFor(ing.per100, ing.grams).kcal).toLowerCase()}
                </span>
              </span>
              <Icon name="chevron" className="size-4 shrink-0 text-muted" />
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
    </Screen>
  );
}
