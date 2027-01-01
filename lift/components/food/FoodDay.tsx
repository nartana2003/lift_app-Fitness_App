"use client";

// The Food tab: the day view, and the screens opened over it (database, ingredient,
// check and log, photo, say it, manual add, dish, goal, supplements, vitamins). No meal is stored until
// a button says so: Log it, Save, Delete, Copy, Duplicate, Add photo, Save and log or a saved food's plus.
import { useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { confirmDialog } from "@/components/ConfirmDialog";
import { findFoods, type Found } from "@/lib/food/ask";
import {
  dayTotals,
  duplicateOf,
  eatenAt,
  editableFood,
  editDraft,
  fmtNutrient,
  fmtValue,
  foodCount,
  ingredientOf,
  lastDays,
  mealTotals,
  newDraft,
  NUTRIENT_LABEL,
  oneServe,
  recentMeals,
  repeatDraft,
  savedAs,
  unitOf,
  usualMeal,
  withIngredients,
  type MealDraft,
  type PickedFood,
} from "@/lib/food/day";
import { lastGrams, type Product } from "@/lib/food/barcode";
import { dailyGoals, otherTargets } from "@/lib/food/goals";
import {
  DEFAULT_FOOD_SETTINGS,
  deleteMeal,
  deleteUserFood,
  closeFoodSetup,
  FOOD_SETUP_CLOSED_KEY,
  foodSettings,
  foodSettingsLoaded,
  mealsBetween,
  photoMealId,
  saveFoodSettings,
  saveMeal,
  saveUserFood,
  supplementsOn,
  userFoods,
} from "@/lib/food/log";
import type { Totals } from "@/lib/food/maths";
import { dailyTargets, type Targets } from "@/lib/food/targets";
import { VITAMINS_AND_MINERALS, type NutrientKey } from "@/lib/food/types";
import { dataUrlToBlob } from "@/lib/dataExport";
import { shrinkPhoto } from "@/lib/exerciseMedia";
import { useGoals } from "@/lib/goals";
import { db, type AiGuess, type MealIngredient, type MealRow, type MealSource, type UserFoodRow } from "@/lib/offline/db";
import { syncMealPhotos } from "@/lib/offline/mealPhotoSync";
import { useRestActive } from "@/lib/restTimer";
import { useToday } from "@/lib/useToday";
import { FixIt, LoggedPhoto, LoggedThumb, LogMenu, MealPhoto, PhotoScreen, SayIt } from "./AskFood";
import { BarcodeScreen } from "./BarcodeScreen";
import { CheckMeal } from "./CheckMeal";
import { FoodSearch, useFoodFile, type SearchTab } from "./FoodSearch";
import { GoalSuggestion, useGoalCheck } from "./GoalCheck";
import { GoalScreen, useBody } from "./GoalScreen";
import { IngredientEditor } from "./IngredientEditor";
import { LoggedIngredient } from "./LoggedIngredient";
import { ManualAdd } from "./ManualAdd";
import { MealMenu } from "./MealMenu";
import { NewDish, type DishDraft } from "./NewDish";
import { Icon, missingNote, NutrientRing, Ring, RingCard, Screen, shownTotal, SwipePages, threes } from "./parts";
import { Supplements } from "./Supplements";
import { TrackNutrients } from "./TrackNutrients";

const SOURCE_ICON: Record<MealSource, "search" | "bookmark" | "pencil" | "mic" | "camera" | "barcode"> = {
  search: "search",
  saved: "bookmark",
  manual: "pencil",
  text: "mic",
  photo: "camera",
  barcode: "barcode",
};

/** How far back recently logged and usual meals are looked for. */
const HISTORY_DAYS = 365;
/** The day strip always reaches back this far, and further to the oldest logged meal. */
const MIN_STRIP_DAYS = 30;

type Editor = { index: number | null; food: PickedFood; start: Pick<MealIngredient, "amount" | "unit"> & { rough?: boolean } };

export function FoodDay() {
  const today = useToday();
  const resting = useRestActive();
  // null follows today, over midnight too.
  const [picked, setPicked] = useState<string | null>(null);
  const history = useLiveQuery(() => mealsBetween(lastDays(today, HISTORY_DAYS)[0], today), [today]);
  const year = lastDays(today, HISTORY_DAYS);
  const oldest = (history ?? []).reduce((min, m) => (m.date < min ? m.date : min), today);
  const days = year.slice(Math.max(0, Math.min(year.indexOf(oldest), year.length - MIN_STRIP_DAYS)));
  const date = picked && days.includes(picked) ? picked : today;
  // Opens on today, at the right-hand end; older days are a swipe away.
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (strip.current) strip.current.scrollLeft = strip.current.scrollWidth;
  }, [days.length]);
  const food = useLiveQuery(async () => ({
    settings: await foodSettings(),
    // Until this is true nothing may write the settings: the account may have some already.
    loaded: await foodSettingsLoaded(),
    setupClosed: !!(await db.meta.get(FOOD_SETUP_CLOSED_KEY)),
  }));
  const settings = food?.settings ?? DEFAULT_FOOD_SETTINGS;
  const own = useLiveQuery(userFoods, [], []);
  const { file, retry } = useFoodFile();
  const body = useBody(!!food?.loaded);
  const { goalType } = useGoals();
  const targets = dailyTargets(body.profile.gender, body.profile.birth_date, today);
  const goals = dailyGoals(settings, body.body, goalType, today);
  const goalCheck = useGoalCheck(settings, body, goalType, today);
  const dayTargets: Partial<Record<NutrientKey, number>> = { ...targets, ...otherTargets(goals, body.profile.gender), protein: goals.protein ?? undefined };
  const setup = !!food?.loaded && !food.setupClosed && settings.activity === null && settings.kcal_goal === null && settings.protein_goal === null;

  const [draft, setDraft] = useState<MealDraft | null>(null);
  /** The draft as opened, to ask before throwing changes away. */
  const [opened, setOpened] = useState("");
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  /** The food of a logged meal that is open. `version` starts its screen again after Fix it; `alone` means it is the meal's only food, opened without Edit meal. */
  const [logged, setLogged] = useState<{ index: number; ingredient: MealIngredient; version: number; alone?: boolean } | null>(null);
  const [status, setStatus] = useState("");
  /** Whether the open meal has a photo, here or on the server. A photo is added once, never replaced. */
  const draftId = draft?.id;
  const hasPhoto = useLiveQuery(async () => !!draftId && !!((await db.meal_photos.get(draftId)) || (await db.meals.get(draftId))?.photo_path), [draftId]);
  const [vitamins, setVitamins] = useState(false);
  /** The day's cards show what was eaten out of the goal instead of what is left: one tap switches them all. */
  const [eaten, setEaten] = useState(false);
  const switchCards = () => setEaten(!eaten);
  const [tab, setTab] = useState<SearchTab>("all");
  const [manual, setManual] = useState(false);
  const [dish, setDish] = useState<DishDraft | null>(null);
  const [editingGoal, setEditingGoal] = useState(false);
  const [supplements, setSupplements] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [menu, setMenu] = useState(false);
  /** The photo being looked at, before there is a meal to check. */
  const [shot, setShot] = useState<File | null>(null);
  const [saying, setSaying] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [fixing, setFixing] = useState(false);
  /** The photo of the meal being checked, stored with it on Log it. */
  const [photo, setPhoto] = useState<Blob | null>(null);
  /** Foods the photo or the words held that matched nothing. */
  const [missing, setMissing] = useState<{ name: string; grams: number }[]>([]);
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

  /** Opens a logged meal, or its food when it holds only one, under the meal's name. */
  const openMeal = (meal: MealRow) => {
    const next = editDraft(meal);
    open(next);
    setStatus("");
    if (next.ingredients.length === 1) setLogged({ index: 0, ingredient: { ...next.ingredients[0], name: next.name }, version: 0, alone: true });
  };

  const openSearch = () => {
    setMenu(false);
    setShot(null);
    setSaying(false);
    setQuery("");
    setTab("all");
    setError("");
    setSearching(true);
  };

  const close = () => {
    setDraft(null);
    setSearching(false);
    setEditor(null);
    setLogged(null);
    setManual(false);
    setDish(null);
    setPhoto(null);
    setMissing([]);
    setStatus("");
    setError("");
  };

  const openPhoto = (file: File) => {
    setMenu(false);
    setShot(file);
  };

  const openSay = () => {
    setMenu(false);
    setShot(null);
    setSaying(true);
  };

  const openScan = () => {
    setMenu(false);
    setShot(null);
    setSaying(false);
    setError("");
    setScanning(true);
  };

  /** Adds to the dish being built or the meal being checked, or starts one for the day on screen. */
  const add = (ingredients: MealIngredient[], source: MealSource, ai_guess?: AiGuess) => {
    setSearching(false);
    setEditor(null);
    setLogged(null);
    setManual(false);
    if (dish) return setDish({ ...dish, ingredients: [...dish.ingredients, ...ingredients] });
    if (draft) return setDraft(withIngredients(draft, [...draft.ingredients, ...ingredients]));
    const next = withIngredients({ ...newDraft(date, source), ai_guess }, ingredients);
    setDraft(next);
    setOpened("");
    setError("");
  };

  /** Starts a meal from what a photo or the user's words held. */
  const check = (found: Found & { ok: true }, source: "photo" | "text", blob: Blob | null = null) => {
    setShot(null);
    setSaying(false);
    setPhoto(blob);
    setMissing(found.missing);
    add(found.ingredients, source, { ingredients: found.ingredients, missing: found.missing });
  };

  /** Those the user has not added by hand since. */
  const uncounted = missing.filter((m) => !draft?.ingredients.some((i) => i.name.toLowerCase() === m.name.toLowerCase()));

  /** Applies a correction to the meal being checked. Returns why it could not, or null. */
  async function fix(text: string, signal: AbortSignal): Promise<string | null> {
    const found = await findFoods({ text }, draft!.ingredients, signal, uncounted);
    if (!found.ok) return found.message;
    if (signal.aborted) return null;
    setDraft(withIngredients(draft!, found.ingredients));
    setMissing(found.missing);
    setFixing(false);
    return null;
  }

  async function say(text: string, signal: AbortSignal): Promise<string | null> {
    const found = await findFoods({ text }, [], signal);
    if (!found.ok) return found.message;
    if (!signal.aborted) check(found, "text");
    return null;
  }

  /** A saved food or dish opened from its row keeps its own name as a new meal. */
  const pickDish = (f: UserFoodRow) => {
    if (draft || dish) return add(oneServe(f), "saved");
    setSearching(false);
    open({ ...newDraft(date, "saved"), name: f.name, named: true, ingredients: oneServe(f) });
    // Not logged yet, so leaving asks.
    setOpened("");
  };

  const pickMeal = (meal: MealRow) => {
    if (draft || dish) return add(meal.ingredients.map((i) => ({ ...i, grams: i.grams * meal.serves, amount: i.amount * meal.serves, ...(meal.serves === 1 ? {} : { serves: (i.serves ?? 1) * meal.serves }) })), "search");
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
  async function write(action: () => Promise<unknown>, then: () => void = close, failed = "Could not save this meal. Check the name and amounts, then try again.") {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
      then();
    } catch {
      setError(failed);
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  const stored = ({ id, date: day, eaten_at, name, serves, source, ingredients, ai_guess }: MealDraft) => ({ id, date: day, eaten_at, name, serves, source, ingredients, ai_guess });

  /** A scanned product, as many grams as the user chose, logged at once. */
  const logProduct = (product: Product, grams: number) => {
    const ingredient = ingredientOf({ ...product, units: product.serving ? { serve: product.serving } : undefined }, grams, "g");
    if (!ingredient) return;
    void write(
      () => saveMeal(stored({ ...newDraft(date, "barcode"), name: product.name, named: true, ingredients: [ingredient] })),
      () => setScanning(false),
    );
  };

  const save = () =>
    draft &&
    write(async () => {
      await saveMeal(stored(draft), new Date(), photo ?? undefined);
      if (photo) void syncMealPhotos();
    });

  /** The ingredients being built: the dish's, else the meal's. */
  const building = dish?.ingredients ?? draft?.ingredients ?? [];
  const setBuilding = (ingredients: MealIngredient[]) => (dish ? setDish({ ...dish, ingredients }) : setDraft(withIngredients(draft!, ingredients)));

  const foodOf = (ing: MealIngredient) => {
    const known = own.find((f) => f.id === ing.food_id) ?? file?.foods.find((f) => f.id === ing.food_id);
    return editableFood(ing, { units: known?.units ?? undefined });
  };

  const editIngredient = (index: number) => {
    const ing = building[index];
    if (!dish && draft?.id) {
      setStatus("");
      setError("");
      return setLogged({ index, ingredient: ing, version: 0 });
    }
    setEditor({ index, food: foodOf(ing), start: ing });
  };

  /** The logged meal with the open food swapped for `made`: none deletes it. */
  const withLogged = (made: MealIngredient[]) =>
    withIngredients(
      draft!,
      draft!.ingredients.flatMap((x, i) => (i === logged!.index ? made : [x])),
    );

  /** The same, with the meal taking the name when that is its only food: it has no name box. */
  const withMade = (made: MealIngredient) => {
    const next = withLogged([made]);
    const renamed = next.ingredients.length === 1 && made.name !== draft!.ingredients[logged!.index].name;
    return renamed ? { ...next, name: made.name } : next;
  };

  /** Stores the meal at once and goes back to it, or to the day when its only food was opened. */
  const keep = (next: MealDraft) =>
    write(
      () => saveMeal(stored(next)),
      () => {
        if (logged?.alone) return close();
        setDraft(next);
        setOpened(JSON.stringify(next));
        setLogged(null);
      },
    );

  async function deleteLogged() {
    const next = withLogged([]);
    const last = next.ingredients.length === 0;
    const ok = await confirmDialog({
      title: last && !logged!.alone ? "Delete this meal?" : "Delete this food?",
      body: last && !logged!.alone ? "It is the only food in it." : undefined,
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!ok) return;
    if (last) return write(() => deleteMeal(draft!.id!), close);
    keep(next);
  }

  const addPhoto = (file: File) => {
    setStatus("");
    return write(
      async () => {
        const blob = dataUrlToBlob(await shrinkPhoto(file));
        const meal = await db.meals.get(draft!.id!);
        if (!meal || meal.deleted_at || meal.photo_path) throw new Error("No meal to add it to");
        await saveMeal(meal, new Date(), blob);
        void syncMealPhotos();
      },
      () => setStatus("Photo added to the meal."),
      "Could not add that photo. Try another one.",
    );
  };

  const copiedTo = (day: string) =>
    day === today ? "Copied to today." : `Copied to ${new Date(`${day}T12:00:00`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" })}.`;

  /** This food alone, as a meal of its own on `day`, at the same time of day. */
  const copyTo = (made: MealIngredient, day: string) => {
    setStatus("");
    return write(
      () => saveMeal({ date: day, eaten_at: eatenAt(day, new Date(draft!.eaten_at)), name: made.name, serves: 1, source: draft!.source, ingredients: [made] }),
      () => setStatus(copiedTo(day)),
      "Could not copy this food. Try again.",
    );
  };

  /** The whole meal as a new one on `day`, with the photo its card shows. */
  const duplicate = (meal: MealRow, day: string) => {
    setStatus("");
    return write(
      async () => {
        const photo = await db.meal_photos.get(await photoMealId(meal.id));
        await saveMeal(duplicateOf(meal, day, today), new Date(), photo?.blob);
        if (photo) void syncMealPhotos();
      },
      () => setStatus(copiedTo(day)),
      "Could not duplicate this meal. Try again.",
    );
  };

  async function removeMeal(meal: MealRow) {
    setStatus("");
    if (!(await confirmDialog({ title: "Delete this meal?", body: meal.name, confirmLabel: "Delete", destructive: true }))) return;
    write(() => deleteMeal(meal.id), () => {}, "Could not delete this meal. Try again.");
  }

  /** Fix it on one food. It stays unsaved; more than one food in the answer goes back to the meal. */
  async function fixOne(text: string, signal: AbortSignal): Promise<string | null> {
    const found = await findFoods({ text }, [logged!.ingredient], signal);
    if (!found.ok) return found.message;
    if (signal.aborted) return null;
    if (found.ingredients.length === 1 && !found.missing.length) {
      setLogged({ ...logged!, ingredient: found.ingredients[0], version: logged!.version + 1 });
    } else {
      setDraft(withLogged(found.ingredients));
      setMissing(found.missing);
      setLogged(null);
    }
    setFixing(false);
    return null;
  }

  const finishIngredient = (made: MealIngredient) => {
    if (editor?.index === null) return add([made], own.some((f) => f.id === made.food_id) ? "saved" : "search");
    setBuilding(building.map((x, i) => (i === editor!.index ? made : x)));
    setEditor(null);
  };

  const logServe = (f: UserFoodRow) =>
    write(
      () => saveMeal({ date, eaten_at: newDraft(date).eaten_at, name: f.name, serves: 1, source: "saved", ingredients: oneServe(f) }),
      close,
      "Could not save this meal. Try again.",
    );

  async function removeFood(f: UserFoodRow) {
    const list = f.kind === "manual" ? "My foods" : "Saved foods";
    if (!(await confirmDialog({ title: `Remove from ${list}?`, body: "Meals already logged stay.", confirmLabel: "Remove", destructive: true }))) return;
    write(() => deleteUserFood(f.id), () => {}, "Could not remove this food. Try again.");
  }

  const saveManual = (input: Parameters<React.ComponentProps<typeof ManualAdd>["onSave"]>[0]) => {
    const adding = !!(draft || dish);
    let made: MealIngredient | undefined;
    write(
      async () => {
        const saved = await saveUserFood(input);
        made = ingredientOf({ id: saved.id, name: saved.name, per100: saved.per100!, units: saved.units! }, 1, "serve")!;
        if (!adding) await saveMeal({ date, eaten_at: newDraft(date).eaten_at, name: saved.name, serves: 1, source: "manual", ingredients: [made] });
      },
      () => (adding ? add([made!], "manual") : close()),
      "Could not save this food. Check the name and amounts, then try again.",
    );
  };

  /** The bookmark: saves this meal to Saved foods, or takes it off again. */
  async function bookmark(meal: MealDraft, then: (status: string) => void = () => {}) {
    const was = savedAs(own, meal);
    if (!was) return write(() => saveUserFood({ kind: "saved", name: meal.name, serves: 1, ingredients: meal.ingredients, per100: null, units: null }), () => then("Saved to Saved foods."));
    // A dish was built by hand, so it asks first.
    if (was.kind === "dish") return removeFood(was);
    write(() => deleteUserFood(was.id), () => then("Removed from Saved foods."));
  }

  async function leaveDish() {
    if (dish && (dish.ingredients.length || dish.name.trim())) {
      if (!(await confirmDialog({ title: "Discard this dish?", body: "It has not been saved.", confirmLabel: "Discard", destructive: true }))) return;
    }
    setDish(null);
    setError("");
    setSearching(true);
  }

  const saveDish = (serves: number) =>
    dish &&
    write(
      () => saveUserFood({ kind: "dish", name: dish.name, serves, ingredients: dish.ingredients, per100: null, units: null }),
      () => {
        setDish(null);
        setTab("saved");
        setQuery("");
        setSearching(true);
      },
      "Could not save this dish. Check the name and amounts, then try again.",
    );

  const closeSetup = () => {
    closeFoodSetup().catch(() => {});
  };

  /** Shown instead of a settings screen until the account's settings are here. */
  const waiting = (title: string, onBack: () => void) => (
    <Screen title={title} onBack={onBack}>
      <p className="text-sm text-muted">Your food settings have not loaded yet. Connect to the internet, then try again.</p>
    </Screen>
  );

  const overlay = logged && !searching ? (
    <LoggedIngredient
      key={`${logged.index}-${logged.version}`}
      ingredient={logged.ingredient}
      food={foodOf(logged.ingredient)}
      tracked={tracked}
      today={today}
      busy={busy}
      error={error}
      status={status}
      onBack={() => {
        if (logged.alone) return close();
        setError("");
        setLogged(null);
      }}
      onSave={(made) => keep(withMade(made))}
      onFix={(made) => {
        setLogged({ ...logged, ingredient: made });
        setFixing(true);
      }}
      onPhoto={hasPhoto === false ? addPhoto : undefined}
      onCopy={copyTo}
      onDelete={deleteLogged}
      {...(logged.alone && {
        photo: <LoggedPhoto id={draft!.id!} />,
        onAdd: (made: MealIngredient) => {
          // Kept while searching, and in the meal when a food is added.
          setStatus("");
          setDraft(withMade(made));
          setLogged({ ...logged, ingredient: made });
          openSearch();
        },
        isSaved: (made: MealIngredient) => !!savedAs(own, withMade(made)),
        onBookmark: (made: MealIngredient) => {
          setStatus("");
          void bookmark(withMade(made), setStatus);
        },
      })}
    />
  ) : editor ? (
    <IngredientEditor
      food={editor.food}
      start={editor.start}
      onBack={() => setEditor(null)}
      onDone={finishIngredient}
      onRemove={
        editor.index === null
          ? undefined
          : () => {
              setBuilding(building.filter((_, i) => i !== editor.index));
              setEditor(null);
            }
      }
    />
  ) : manual ? (
    <ManualAdd action={draft || dish ? "Save and add" : "Save and log"} busy={busy} error={error} onBack={() => setManual(false)} onSave={saveManual} />
  ) : searching ? (
    <FoodSearch
      query={query}
      onQuery={setQuery}
      file={file}
      onRetry={retry}
      recent={recentMeals(history ?? [])}
      onBack={() => {
        setError("");
        setSearching(false);
      }}
      onFood={(f) => setEditor({ index: null, food: f, start: f.units?.serve && own.some((o) => o.id === f.id) ? { amount: 1, unit: "serve" } : { amount: 100, unit: "g" } })}
      onDish={pickDish}
      error={error}
      onMeal={pickMeal}
      tab={tab}
      onTab={setTab}
      onManual={() => {
        setError("");
        setManual(true);
      }}
      onNewDish={
        draft || dish
          ? undefined
          : () => {
              setError("");
              setSearching(false);
              setDish({ name: "", serves: "", ingredients: [] });
            }
      }
      onLog={draft || dish ? undefined : logServe}
      onRemove={removeFood}
    />
  ) : dish ? (
    <NewDish dish={dish} busy={busy} error={error} onChange={setDish} onBack={leaveDish} onAdd={openSearch} onIngredient={editIngredient} onSave={saveDish} />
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
      saved={!!savedAs(own, draft)}
      onBookmark={() => bookmark(draft)}
      photo={photo ? <MealPhoto blob={photo} /> : draft.id && <LoggedPhoto id={draft.id} />}
      missing={uncounted.map((m) => m.name)}
      onFix={() => setFixing(true)}
    />
  ) : scanning ? (
    <BarcodeScreen
      busy={busy}
      error={error}
      lastGrams={(id) => lastGrams(history ?? [], id)}
      onLog={logProduct}
      onWrongProduct={(file) => {
        setScanning(false);
        setShot(file);
      }}
      onBack={() => {
        setError("");
        setScanning(false);
      }}
    />
  ) : shot ? (
    <PhotoScreen file={shot} onRetake={setShot} onFound={(found, blob) => check(found, "photo", blob)} onSay={openSay} onSearch={openSearch} onBack={() => setShot(null)} />
  ) : saying ? (
    <SayIt onSend={say} onSearch={openSearch} onBack={() => setSaying(false)} />
  ) : editingGoal ? (
    food?.loaded ? (
      <GoalScreen setup={false} settings={settings} state={body} goalType={goalType} today={today} onClose={() => setEditingGoal(false)} onSupplements={() => setSupplements(true)} onNutrients={() => setChoosing(true)} />
    ) : (
      waiting("Edit goal", () => setEditingGoal(false))
    )
  ) : vitamins ? (
    <Vitamins totals={totals} foods={foods} tracked={tracked} targets={targets} isToday={date === today} onBack={() => setVitamins(false)} onChoose={() => setChoosing(true)} onSupplements={() => setSupplements(true)} />
  ) : setup ? (
    <GoalScreen setup settings={settings} state={body} goalType={goalType} today={today} onClose={closeSetup} />
  ) : null;

  const vitaminsLink = (
    <button type="button" className="flex min-h-11 items-center gap-1 text-sm font-semibold" onClick={() => setVitamins(true)}>
      Vitamins and minerals
      <Icon name="chevron" className="size-4" />
    </button>
  );

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <h1 className="py-3 text-2xl font-bold tracking-tight">Food</h1>
        <button type="button" className="min-h-11 text-sm font-semibold" onClick={() => setEditingGoal(true)}>
          Edit goal
        </button>
      </div>
      <div ref={strip} role="group" aria-label="Days" className="mb-3 flex snap-x overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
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
              className={`flex w-[calc(100%/7)] min-w-11 shrink-0 snap-start flex-col items-center gap-1 rounded-2xl py-1.5 ${on ? "bg-surface-2" : ""}`}
              onClick={() => {
                setPicked(day === today ? null : day);
                setStatus("");
                setError("");
              }}
            >
              <span className="text-xs text-muted">{d.toLocaleDateString("en-AU", d.getDate() === 1 ? { month: "short" } : { weekday: "short" })}</span>
              {goals.kcal ? (
                <Ring fraction={kcal / goals.kcal} size={40} stroke={3}>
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
          <CaloriesCard total={shownTotal(totals, "kcal", foods)} goal={goals.kcal} note={missingNote(totals, "kcal")} eaten={eaten} onSwitch={switchCards} />
          {food?.loaded && date === today && <GoalSuggestion check={goalCheck} own={settings.kcal_goal !== null} today={today} onUse={(kcal_goal) => saveFoodSettings({ kcal_goal })} />}

          {meals.length === 0 ? (
            <>
              <h2 className="pt-1 font-bold">{date === today && !history.length ? "Log your first meal" : "Nothing logged"}</h2>
              {!history.length && <p className="text-sm text-muted">Tap the plus button to add food.</p>}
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
                  ...[["protein", "carbs", "fat"] as const, ...threes(["fibre", "sugar", "sodium", ...tracked] as const)].map((page) =>
                    page.map((k) => <RingCard key={k} totals={totals} k={k} foods={foods} target={dayTargets[k]} eaten={eaten} onSwitch={switchCards} />),
                  ),
                ]}
              />
              <h2 className="font-bold">Logged</h2>
              {!overlay && status && (
                <p role="status" className="text-sm text-muted">
                  {status}
                </p>
              )}
              {!overlay && error && (
                <p role="alert" className="text-sm text-bad">
                  {error}
                </p>
              )}
              <ul className="space-y-3">
                {meals.map((m) => {
                  const t = mealTotals(m).total;
                  return (
                    <li key={m.id} className="flex min-h-25 overflow-hidden rounded-2xl border border-border">
                      <button type="button" className="flex min-w-0 flex-1 text-left" onClick={() => openMeal(m)}>
                        {/* The photo fills the side however tall a long name makes the card. */}
                        <span className="relative w-25 shrink-0 bg-surface-2">
                          <span className="absolute inset-0 grid place-items-center">
                            <LoggedThumb id={m.id}>
                              <Icon name={SOURCE_ICON[m.source]} className="size-6" />
                            </LoggedThumb>
                          </span>
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col justify-center gap-1 py-3 pl-3">
                          <span className="flex items-baseline justify-between gap-2">
                            <span id={`meal-${m.id}`} className="min-w-0 break-words text-sm font-semibold">{m.name}</span>
                            <span className="shrink-0 text-xs text-muted">{new Date(m.eaten_at).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" })}</span>
                          </span>
                          <span className="text-sm font-semibold">{t.kcal === undefined ? "Calories not listed" : fmtNutrient("kcal", t.kcal)}</span>
                          <span className="text-xs text-muted">{t.protein === undefined ? "Protein not listed" : `${fmtNutrient("protein", t.protein)} protein`}</span>
                        </span>
                      </button>
                      <MealMenu nameId={`meal-${m.id}`} today={today} busy={busy} onDuplicate={(day) => duplicate(m, day)} onDelete={() => removeMeal(m)} />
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
        <button type="button" aria-label="Log food" className="pointer-events-auto grid size-14 place-items-center rounded-full bg-accent text-accent-ink shadow-lg" onClick={() => setMenu(true)}>
          <Icon name="plus" className="size-6" />
        </button>
      </div>

      {menu && <LogMenu onSay={openSay} onPhoto={openPhoto} onScan={openScan} onSearch={openSearch} onClose={() => setMenu(false)} />}
      {overlay}
      {fixing && draft && <FixIt onSend={logged ? fixOne : fix} onClose={() => setFixing(false)} />}
      {/* Over the screen it was opened from, which keeps what was typed there. */}
      {choosing && (food?.loaded ? <TrackNutrients tracked={tracked} targets={targets} onBack={() => setChoosing(false)} /> : waiting("What to track", () => setChoosing(false)))}
      {supplements && (food?.loaded ? <Supplements list={settings.supplements} onBack={() => setSupplements(false)} /> : waiting("Supplements", () => setSupplements(false)))}
    </>
  );
}

function CaloriesCard({ total, goal, note, eaten, onSwitch }: { total: number | undefined; goal: number | null; note: string; eaten: boolean; onSwitch: () => void }) {
  const left = goal && total !== undefined && !eaten ? goal - total : null;
  const value = left === null ? total : Math.abs(left);
  const label = left === null ? "Calories eaten" : left < 0 ? "Calories over" : "Calories left";
  const body = (
    <span className="min-w-0 flex-1">
      <span className={`block font-bold ${value === undefined ? "text-2xl" : "text-4xl"}`}>
        {fmtValue("kcal", value)}
        {goal && left === null ? <span className="whitespace-nowrap text-base font-normal text-muted"> / {fmtValue("kcal", goal)}</span> : null}
      </span>
      <span className="block text-sm text-muted">{label}</span>
      {note && <span className="block text-xs text-muted">{note}</span>}
    </span>
  );
  if (!goal) return <div className="card flex p-4">{body}</div>;
  const fraction = (total ?? 0) / goal;
  return (
    <button type="button" className="card flex w-full items-center gap-3 p-4 text-left" onClick={onSwitch}>
      {body}
      <Ring fraction={fraction} size={88} stroke={8}>
        <span className="text-sm font-semibold">{Math.round(fraction * 100)}%</span>
      </Ring>
    </button>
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
  onChoose,
  onSupplements,
}: {
  totals: Totals;
  foods: number;
  tracked: readonly (typeof VITAMINS_AND_MINERALS)[number][];
  targets: Targets | undefined;
  isToday: boolean;
  onBack: () => void;
  onChoose: () => void;
  onSupplements: () => void;
}) {
  return (
    <Screen
      title="Vitamins and minerals"
      onBack={onBack}
      right={
        <button type="button" className="min-h-11 shrink-0 px-1 text-sm font-semibold" onClick={onChoose}>
          Choose
        </button>
      }
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-bold">{isToday ? "So far today" : "That day"}</h3>
        <span className="text-xs text-muted">
          {foods} {foods === 1 ? "food" : "foods"} logged
        </span>
      </div>
      <ul className="grid grid-cols-3 gap-2">
        {tracked.map((k) => {
          const value = shownTotal(totals, k, foods);
          const note = missingNote(totals, k);
          return (
            <li key={k} className="card flex min-w-0 flex-col items-center rounded-xl px-1.5 py-3 text-center">
              <NutrientRing k={k} fraction={targets ? (value ?? 0) / targets[k] : 0} size={60} stroke={5} />
              <b className="mt-1.5 text-sm">{fmtValue(k, value)}</b>
              <span className="text-xs text-muted">{NUTRIENT_LABEL[k]}</span>
              <span className="text-[11px] text-muted">
                {targets ? `of ${targets[k].toLocaleString("en-US")} ${unitOf(k)}` : value !== undefined && unitOf(k)}
              </span>
              {note && <span className="text-[11px] leading-tight text-muted">{note}</span>}
            </li>
          );
        })}
      </ul>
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
      <button type="button" className="btn-ghost w-full" onClick={onSupplements}>
        Supplements
      </button>
    </Screen>
  );
}
