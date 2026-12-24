"use client";

// The Food tab: the day view, and the screens opened over it (database, ingredient,
// check and log, vitamins). Nothing is stored until Log it, Save, Log again or Delete.
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { confirmDialog } from "@/components/ConfirmDialog";
import {
  dayTotals,
  draftOf,
  editableFood,
  fmtNutrient,
  fmtValue,
  foodCount,
  lastDays,
  mealTotals,
  newDraft,
  NUTRIENT_LABEL,
  oneServe,
  recentMeals,
  repeatDraft,
  unitOf,
  usualMeal,
  withIngredients,
  type MealDraft,
  type PickedFood,
} from "@/lib/food/day";
import { DEFAULT_FOOD_SETTINGS, deleteMeal, foodSettings, mealsBetween, saveMeal, supplementsOn, userFoods } from "@/lib/food/log";
import type { Totals } from "@/lib/food/maths";
import { dailyTargets, type Targets } from "@/lib/food/targets";
import { VITAMINS_AND_MINERALS } from "@/lib/food/types";
import type { MealIngredient, MealRow, MealSource } from "@/lib/offline/db";
import { emptyProfile, loadProfile } from "@/lib/profile";
import { useRestActive } from "@/lib/restTimer";
import { useToday } from "@/lib/useToday";
import { CheckMeal } from "./CheckMeal";
import { FoodSearch, useFoodFile } from "./FoodSearch";
import { IngredientEditor } from "./IngredientEditor";
import { Icon, missingNote, NutrientCard, Ring, Screen, shownTotal, SwipePages, threes } from "./parts";

const SOURCE_ICON: Record<MealSource, "search" | "bookmark" | "pencil" | "mic" | "camera" | "barcode"> = {
  search: "search",
  saved: "bookmark",
  manual: "pencil",
  text: "mic",
  photo: "camera",
  barcode: "barcode",
};

/** How far back recently logged and usual meals are looked for. */
const HISTORY_DAYS = 60;

type Editor = { index: number | null; food: PickedFood; start: Pick<MealIngredient, "amount" | "unit"> & { rough?: boolean } };

export function FoodDay() {
  const today = useToday();
  const resting = useRestActive();
  // null follows today, over midnight too.
  const [picked, setPicked] = useState<string | null>(null);
  const days = lastDays(today);
  const date = picked && days.includes(picked) ? picked : today;
  const history = useLiveQuery(() => mealsBetween(lastDays(today, HISTORY_DAYS)[0], today), [today]);
  const settings = useLiveQuery(foodSettings, [], DEFAULT_FOOD_SETTINGS);
  const own = useLiveQuery(userFoods, [], []);
  const { file, retry } = useFoodFile();
  const [profile, setProfile] = useState(emptyProfile);
  useEffect(() => {
    let live = true;
    loadProfile()
      .then((p) => live && setProfile(p))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const targets = dailyTargets(profile.gender, profile.birth_date, today);

  const [draft, setDraft] = useState<MealDraft | null>(null);
  /** The draft as opened, to ask before throwing changes away. */
  const [opened, setOpened] = useState("");
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [vitamins, setVitamins] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const working = useRef(false);

  const mealsOfDay = (day: string) => (history ?? []).filter((m) => m.date === day);
  const totalsOfDay = (day: string) => dayTotals(mealsOfDay(day), supplementsOn(settings, day));
  const meals = mealsOfDay(date);
  const totals = totalsOfDay(date);
  const foods = foodCount(meals);
  const tracked = VITAMINS_AND_MINERALS.filter((k) => settings.tracked.includes(k));
  const supplemented = supplementsOn(settings, date).length > 0;
  const usual = usualMeal(history ?? []);

  const open = (next: MealDraft) => {
    setDraft(next);
    setOpened(JSON.stringify(next));
    setError("");
  };

  const openSearch = () => {
    setQuery("");
    setSearching(true);
  };

  const close = () => {
    setDraft(null);
    setSearching(false);
    setEditor(null);
    setError("");
  };

  /** Adds to the meal being checked, or starts one for the day on screen. */
  const add = (ingredients: MealIngredient[], source: MealSource) => {
    setSearching(false);
    setEditor(null);
    if (draft) return setDraft(withIngredients(draft, [...draft.ingredients, ...ingredients]));
    const next = withIngredients(newDraft(date, source), ingredients);
    setDraft(next);
    setOpened("");
    setError("");
  };

  const pickMeal = (meal: MealRow) => {
    if (draft) return add(meal.ingredients.map((i) => ({ ...i, grams: i.grams * meal.serves, amount: i.amount * meal.serves })), "search");
    setSearching(false);
    open(repeatDraft(meal, date));
    // Not a change the user made, but not logged either: leaving still asks.
    setOpened("");
  };

  async function back() {
    if (!draft) return;
    if (JSON.stringify(draft) !== opened && draft.ingredients.length + (draft.id ? 1 : 0) > 0) {
      const ok = await confirmDialog({
        title: draft.id ? "Discard changes?" : "Discard this meal?",
        body: draft.id ? undefined : "It has not been logged.",
        confirmLabel: "Discard",
        destructive: true,
      });
      if (!ok) return;
    }
    close();
  }

  /** One write at a time, so a second tap cannot log a meal twice. */
  async function write(action: () => Promise<unknown>, then: () => void = close) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
      then();
    } catch {
      setError("Could not save this meal. Check the name and amounts, then try again.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  const stored = ({ id, date: day, eaten_at, name, serves, source, ingredients }: MealDraft) => ({ id, date: day, eaten_at, name, serves, source, ingredients });

  const save = () => draft && write(() => saveMeal(stored(draft)));

  const logAgain = () => {
    if (!draft) return;
    const now = new Date();
    write(
      () => saveMeal({ ...stored(draft), id: undefined, date: today, eaten_at: now.toISOString() }),
      () => {
        setPicked(null);
        close();
      },
    );
  };

  async function remove() {
    const id = draft?.id;
    if (!id) return;
    if (!(await confirmDialog({ title: "Delete this meal?", confirmLabel: "Delete", destructive: true }))) return;
    write(() => deleteMeal(id));
  }

  const editIngredient = (index: number) => {
    const ing = draft!.ingredients[index];
    const known = own.find((f) => f.id === ing.food_id) ?? file?.foods.find((f) => f.id === ing.food_id);
    setEditor({ index, food: editableFood(ing, { units: known?.units ?? undefined }), start: ing });
  };

  const finishIngredient = (made: MealIngredient) => {
    if (editor?.index === null) return add([made], own.some((f) => f.id === made.food_id) ? "saved" : "search");
    setDraft(withIngredients(draft!, draft!.ingredients.map((x, i) => (i === editor!.index ? made : x))));
    setEditor(null);
  };

  const overlay = editor ? (
    <IngredientEditor
      food={editor.food}
      start={editor.start}
      onBack={() => setEditor(null)}
      onDone={finishIngredient}
      onRemove={
        editor.index === null
          ? undefined
          : () => {
              setDraft(withIngredients(draft!, draft!.ingredients.filter((_, i) => i !== editor.index)));
              setEditor(null);
            }
      }
    />
  ) : searching ? (
    <FoodSearch
      query={query}
      onQuery={setQuery}
      file={file}
      onRetry={retry}
      recent={recentMeals(history ?? [])}
      onBack={() => setSearching(false)}
      onFood={(food) => setEditor({ index: null, food, start: { amount: 100, unit: "g" } })}
      onDish={(f) => add(oneServe(f), "saved")}
      onMeal={pickMeal}
    />
  ) : draft ? (
    <CheckMeal
      draft={draft}
      today={today}
      tracked={tracked}
      busy={busy}
      error={error}
      onChange={setDraft}
      onBack={back}
      onAdd={openSearch}
      onIngredient={editIngredient}
      onSave={save}
      onDelete={remove}
      onAgain={logAgain}
    />
  ) : vitamins ? (
    <Vitamins totals={totals} foods={foods} tracked={tracked} targets={targets} isToday={date === today} onBack={() => setVitamins(false)} />
  ) : null;

  const vitaminsLink = (
    <button type="button" className="flex min-h-11 items-center gap-1 text-sm font-semibold" onClick={() => setVitamins(true)}>
      Vitamins and minerals
      <Icon name="chevron" className="size-4" />
    </button>
  );

  return (
    <>
      <h1 className="py-3 text-2xl font-bold tracking-tight">Food</h1>
      <div role="group" aria-label="Days" className="mb-3 flex justify-between">
        {days.map((day) => {
          const d = new Date(`${day}T12:00:00`);
          const on = day === date;
          const kcal = totalsOfDay(day).total.kcal ?? 0;
          return (
            <button
              key={day}
              type="button"
              aria-pressed={on}
              aria-label={d.toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long" })}
              className={`flex min-w-11 flex-col items-center gap-1 rounded-2xl py-1.5 ${on ? "bg-surface-2" : ""}`}
              onClick={() => setPicked(day === today ? null : day)}
            >
              <span className="text-xs text-muted">{d.toLocaleDateString("en-AU", { weekday: "short" })}</span>
              {settings.kcal_goal ? (
                <Ring fraction={kcal / settings.kcal_goal} size={40} stroke={3}>
                  <span className={`text-sm ${on ? "font-bold" : ""}`}>{d.getDate()}</span>
                </Ring>
              ) : (
                <span className={`grid size-10 place-items-center rounded-full border text-sm ${on ? "border-2 border-accent font-bold" : "border-border"}`}>{d.getDate()}</span>
              )}
            </button>
          );
        })}
      </div>

      {history !== undefined && (
        <div className="space-y-3">
          <CaloriesCard total={shownTotal(totals, "kcal", foods)} goal={settings.kcal_goal} note={missingNote(totals, "kcal")} />

          {meals.length === 0 ? (
            <>
              <h2 className="pt-1 font-bold">{date === today && !history.length ? "Log your first meal" : "Nothing logged"}</h2>
              <button type="button" className="card flex w-full flex-col items-center gap-2 p-5 text-sm font-semibold" onClick={openSearch}>
                <Icon name="search" className="size-6" />
                Food database
              </button>
              {usual && (
                <div className="flex items-center gap-3 border-b border-border py-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold">Usual meal</p>
                    <p className="text-xs text-muted">
                      {usual.name}, {fmtNutrient("kcal", mealTotals(usual).total.kcal)}
                    </p>
                  </div>
                  <button type="button" aria-label="Add usual meal" className="grid size-11 shrink-0 place-items-center rounded-full bg-surface-2" onClick={() => pickMeal(usual)}>
                    <Icon name="plus" />
                  </button>
                </div>
              )}
              {supplemented && <div className="flex justify-end">{vitaminsLink}</div>}
            </>
          ) : (
            <>
              <SwipePages
                right={vitaminsLink}
                pages={[
                  (["protein", "carbs", "fat"] as const).map((k) =>
                    k === "protein" && settings.protein_goal ? (
                      <ProteinLeft key={k} total={shownTotal(totals, k, foods)} goal={settings.protein_goal} note={missingNote(totals, k)} />
                    ) : (
                      <NutrientCard key={k} totals={totals} k={k} foods={foods} />
                    ),
                  ),
                  ...threes(["fibre", "sugar", "sodium", ...tracked] as const).map((page) => page.map((k) => <NutrientCard key={k} totals={totals} k={k} foods={foods} />)),
                ]}
              />
              <h2 className="font-bold">Logged</h2>
              <ul className="divide-y divide-border">
                {meals.map((m) => {
                  const t = mealTotals(m).total;
                  return (
                    <li key={m.id}>
                      <button type="button" className="flex w-full items-center gap-3 py-3 text-left" onClick={() => open(draftOf(m))}>
                        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-surface-2">
                          <Icon name={SOURCE_ICON[m.source]} className="size-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold">{m.name}</span>
                          <span className="block text-xs text-muted">
                            {t.kcal === undefined ? "Calories not listed" : fmtNutrient("kcal", t.kcal)}
                            {t.protein === undefined ? ", protein not listed" : `, ${fmtNutrient("protein", t.protein)} protein`},{" "}
                            {new Date(m.eaten_at).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" })}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      )}

      {/* Room to scroll the last meal clear of the plus button. */}
      <div className="h-20" />
      <div
        className={`pointer-events-none fixed left-1/2 z-30 flex w-full max-w-lg -translate-x-1/2 justify-end px-4 ${resting ? "bottom-[calc(10rem+env(safe-area-inset-bottom))]" : "bottom-[calc(4.5rem+env(safe-area-inset-bottom))]"}`}
      >
        <button type="button" aria-label="Log food" className="pointer-events-auto grid size-14 place-items-center rounded-full bg-accent text-accent-ink shadow-lg" onClick={openSearch}>
          <Icon name="plus" className="size-6" />
        </button>
      </div>

      {overlay}
    </>
  );
}

function CaloriesCard({ total, goal, note }: { total: number | undefined; goal: number | null; note: string }) {
  const [showEaten, setShowEaten] = useState(false);
  const left = goal && total !== undefined && !showEaten ? goal - total : null;
  const value = left === null ? total : Math.abs(left);
  const label = left === null ? "Calories eaten" : left < 0 ? "Calories over" : "Calories left";
  const body = (
    <span className="min-w-0 flex-1">
      <span className={`block font-bold ${value === undefined ? "text-2xl" : "text-4xl"}`}>{fmtValue("kcal", value)}</span>
      <span className="block text-sm text-muted">{label}</span>
      {goal && left === null ? <span className="block text-xs text-muted">Goal {fmtNutrient("kcal", goal)}</span> : null}
      {note && <span className="block text-xs text-muted">{note}</span>}
    </span>
  );
  if (!goal) return <div className="card flex p-4">{body}</div>;
  const fraction = (total ?? 0) / goal;
  return (
    <button type="button" className="card flex w-full items-center gap-3 p-4 text-left" onClick={() => setShowEaten(!showEaten)}>
      {body}
      <Ring fraction={fraction} size={88} stroke={8}>
        <span className="text-sm font-semibold">{Math.round(fraction * 100)}%</span>
      </Ring>
    </button>
  );
}

function ProteinLeft({ total, goal, note }: { total: number | undefined; goal: number; note: string }) {
  const left = total === undefined ? undefined : goal - total;
  return (
    <div className="card min-w-0 rounded-xl p-3">
      <p className="font-bold">{left === undefined ? "Not listed" : fmtNutrient("protein", Math.abs(left))}</p>
      <p className="truncate text-xs text-muted">{left !== undefined && left < 0 ? "Protein over" : "Protein left"}</p>
      <Ring fraction={(total ?? 0) / goal} size={48} stroke={5}>
        <span className="text-[11px] font-semibold">{Math.round(((total ?? 0) / goal) * 100)}%</span>
      </Ring>
      {note && <p className="text-[11px] leading-tight text-muted">{note}</p>}
    </div>
  );
}

/** Every tracked vitamin and mineral of the day, against the targets for the user's age and sex. */
function Vitamins({
  totals,
  foods,
  tracked,
  targets,
  isToday,
  onBack,
}: {
  totals: Totals;
  foods: number;
  tracked: readonly (typeof VITAMINS_AND_MINERALS)[number][];
  targets: Targets | undefined;
  isToday: boolean;
  onBack: () => void;
}) {
  return (
    <Screen title="Vitamins and minerals" onBack={onBack}>
      <div className="card px-4">
        <div className="flex items-center justify-between gap-2 py-3">
          <h3 className="font-bold">{isToday ? "So far today" : "That day"}</h3>
          <span className="text-xs text-muted">
            {foods} {foods === 1 ? "food" : "foods"} logged
          </span>
        </div>
        <ul className="divide-y divide-border border-t border-border">
          {tracked.map((k) => {
            const value = shownTotal(totals, k, foods);
            const note = missingNote(totals, k);
            return (
              <li key={k} className="py-3 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block font-semibold">{NUTRIENT_LABEL[k]}</span>
                    {note && <span className="block text-xs text-muted">{note}</span>}
                  </span>
                  <span className="whitespace-nowrap">
                    <b>{fmtValue(k, value)}</b>
                    <span className="text-muted">
                      {targets ? ` / ${targets[k].toLocaleString("en-US")} ${unitOf(k)}` : value !== undefined && ` ${unitOf(k)}`}
                    </span>
                  </span>
                </div>
                {targets && value !== undefined && (
                  <div aria-hidden className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-2">
                    <div className="h-full rounded-full bg-muted" style={{ width: `${Math.min(value / targets[k], 1) * 100}%` }} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      {targets ? (
        <p className="text-xs text-muted">Targets are the Australian daily intakes for your age and sex. They do not cover pregnancy or breastfeeding.</p>
      ) : (
        <p className="text-sm">
          <Link href="/profile" className="underline">
            Add your sex and birth date in Profile
          </Link>{" "}
          to see daily targets.
        </p>
      )}
      <p className="text-xs text-muted">Totals are estimates from food, not a test for a deficiency.</p>
    </Screen>
  );
}
