"use client";

// One food of a logged meal: its name, serves, amount and every nutrient, with a menu
// for the meal's photo, copying this food to a day and deleting it.
import { useEffect, useRef, useState } from "react";
import { describeAmount, ingredientOf, round2, typedNumber, type PickedFood } from "@/lib/food/day";
import { GRAMS_PER_OZ, nutrientsFor, sumNutrients } from "@/lib/food/maths";
import type { NutrientKey, VitaminOrMineral } from "@/lib/food/types";
import type { MealIngredient } from "@/lib/offline/db";
import { Icon, NutrientCard, roundButton, Screen, SwipePages, threes } from "./parts";

const UNIT_LABEL: Record<string, string> = { g: "g", oz: "Oz", cup: "Cup", piece: "Piece", tbsp: "Tbsp", tsp: "Tsp", slice: "Slice", bowl: "Bowl", serve: "Serve" };
const MAX_SERVES = 100;
/** The most one ingredient may weigh; the sync rules refuse more. */
const MAX_GRAMS = 100_000;
const MAX_NAME = 200;

/** Nothing changes until Save. */
export function LoggedIngredient({
  ingredient,
  food,
  tracked,
  today,
  busy,
  error,
  status,
  onBack,
  onSave,
  onFix,
  onPhoto,
  onCopy,
  onDelete,
  photo,
  onAdd,
  isSaved,
  onBookmark,
}: {
  ingredient: MealIngredient;
  /** The same food with the units it can be measured in. */
  food: PickedFood;
  tracked: VitaminOrMineral[];
  today: string;
  busy: boolean;
  error: string;
  status: string;
  onBack: () => void;
  onSave: (made: MealIngredient) => void;
  onFix: (made: MealIngredient) => void;
  /** Left out when the meal already has a photo. */
  onPhoto?: (file: File) => void;
  onCopy: (made: MealIngredient, date: string) => void;
  onDelete: () => void;
  /** These are for the only food of a meal, which opens here without Edit meal. */
  photo?: React.ReactNode;
  onAdd?: (made: MealIngredient) => void;
  isSaved?: (made: MealIngredient) => boolean;
  onBookmark?: (made: MealIngredient) => void;
}) {
  const startServes = ingredient.serves ?? 1;
  const [name, setName] = useState(ingredient.name);
  const [serves, setServes] = useState(startServes);
  const [unit, setUnit] = useState(ingredient.unit);
  const [text, setText] = useState(String(round2(ingredient.amount / startServes)));
  const [touched, setTouched] = useState(false);
  /** The amount itself was changed, not only the serves. */
  const [retyped, setRetyped] = useState(false);
  const [menu, setMenu] = useState(false);
  const [copying, setCopying] = useState(false);
  const [day, setDay] = useState(today);

  /** The open menu or sheet. Focus moves into it, and back to the dots when it closes. */
  const panel = useRef<HTMLDivElement>(null);
  const dots = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!menu && !copying) return;
    const opener = dots.current;
    panel.current?.querySelector<HTMLElement>("[role=menuitem]:not(:disabled), input")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMenu(false);
      setCopying(false);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      opener?.focus();
    };
  }, [menu, copying]);

  /** One serve, unrounded until the amount is changed. */
  const each = retyped ? (typedNumber(text) ?? NaN) : ingredient.amount / startServes;
  const whole = text.trim() ? ingredientOf(food, each * serves, unit) : undefined;
  const named = name.trim();
  const made: MealIngredient | undefined = !touched
    ? { ...ingredient, name: named }
    : whole && { ...whole, name: named, rough: false, ...(serves === 1 ? {} : { serves }) };
  const ok = !!made && !!named && made.grams > 0 && made.grams <= MAX_GRAMS && made.amount <= MAX_GRAMS;
  const totals = sumNutrients(ok ? [nutrientsFor(food.per100, made.grams)] : []);
  const foods = ok ? 1 : 0;
  const keys: NutrientKey[] = ["protein", "carbs", "fat", "fibre", "sugar", "sodium", ...tracked];

  const choose = (next: string) => {
    if (next === unit) return;
    // A weight carries over; a household measure starts at one.
    const grams = whole ? whole.grams / serves : 100;
    setText(String(next === "g" ? Math.round(grams) : next === "oz" ? round2(grams / GRAMS_PER_OZ) : 1));
    setUnit(next);
    setTouched(true);
    setRetyped(true);
  };
  const step = (by: number) => {
    setServes((n) => Math.min(MAX_SERVES, Math.max(0.5, n + by)));
    setTouched(true);
  };

  const saved = ok && !!isSaved?.(made);
  const item = "flex min-h-12 w-full items-center gap-3 px-4 text-left text-sm";

  return (
    <>
    <Screen
      title="Edit ingredient"
      onBack={onBack}
      right={
        <button ref={dots} type="button" className={roundButton} aria-label="More options" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
          <Icon name="dots" />
        </button>
      }
      footer={
        <>
          <button type="button" className="btn-ghost flex-1" disabled={busy || !ok} onClick={() => ok && onFix(made)}>
            Fix it
          </button>
          <button type="button" className="btn-primary flex-1" disabled={busy || !ok} onClick={() => ok && onSave(made)}>
            Save
          </button>
        </>
      }
    >
      {photo}
      <label className="block">
        <span className="mb-1 block text-sm font-semibold">Name</span>
        <input className="field font-bold" maxLength={MAX_NAME} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-semibold">Serves</span>
        <div className="card flex items-center rounded-full">
          <button type="button" aria-label="Fewer serves" className="grid size-11 place-items-center" disabled={serves <= 0.5} onClick={() => step(-0.5)}>
            <Icon name="minus" />
          </button>
          <output aria-label="Serves" className="min-w-8 text-center font-semibold">
            {round2(serves)}
          </output>
          <button type="button" aria-label="More serves" className="grid size-11 place-items-center" disabled={serves >= MAX_SERVES} onClick={() => step(0.5)}>
            <Icon name="plus" />
          </button>
        </div>
      </div>
      <div role="group" aria-label="Measurement" className="flex flex-wrap gap-2">
        {["g", "oz", ...Object.keys(food.units ?? {})].map((u) => (
          <button key={u} type="button" aria-pressed={u === unit} className={`min-h-11 min-w-14 ${u === unit ? "chip-on" : "chip"}`} onClick={() => choose(u)}>
            {UNIT_LABEL[u] ?? u}
          </button>
        ))}
      </div>
      <label className="flex items-center justify-between gap-3">
        <span className="text-sm font-semibold">Amount per serve</span>
        <input
          inputMode="decimal"
          className="field-compact w-28 py-2.5 text-right"
          value={text}
          onFocus={(e) => e.target.select()}
          onChange={(e) => {
            setText(e.target.value);
            setTouched(true);
            setRetyped(true);
          }}
        />
      </label>
      {ok && (unit !== "g" || serves !== 1) && (
        <p className="text-right text-xs text-muted">
          {unit === "g" ? "" : `${describeAmount(made)} is `}
          {Math.round(made.grams)} g in total
        </p>
      )}
      <NutrientCard totals={totals} k="kcal" foods={foods} />
      <SwipePages pages={threes(keys).map((page) => page.map((k) => <NutrientCard key={k} totals={totals} k={k} foods={foods} />))} />
      {status && (
        <p role="status" className="text-sm text-muted">
          {status}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
    </Screen>

      {menu && (
        <div className="fixed inset-0 z-[60]">
          <button type="button" aria-label="Close menu" className="absolute inset-0 cursor-default" onClick={() => setMenu(false)} />
          <div className="relative mx-auto max-w-lg">
          <div ref={panel} role="menu" aria-label="More options" className="card absolute right-4 top-[calc(max(env(safe-area-inset-top),12px)+3rem)] w-64 overflow-hidden shadow-lg">
            {onPhoto && (
              <label role="menuitem" tabIndex={0} className={`${item} relative cursor-pointer`} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && e.currentTarget.querySelector("input")?.click()}>
                <Icon name="camera" />
                Add photo
                <input
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  tabIndex={-1}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    setMenu(false);
                    if (file) onPhoto(file);
                  }}
                />
              </label>
            )}
            {onAdd && (
              <button
                type="button"
                role="menuitem"
                className={item}
                disabled={busy || !ok}
                onClick={() => {
                  setMenu(false);
                  if (ok) onAdd(made);
                }}
              >
                <Icon name="plus" />
                Add more
              </button>
            )}
            {onBookmark && (
              <button
                type="button"
                role="menuitem"
                className={item}
                disabled={busy || !ok}
                onClick={() => {
                  setMenu(false);
                  if (ok) onBookmark(made);
                }}
              >
                <Icon name="bookmark" className={`size-5 ${saved ? "fill-current" : ""}`} />
                {saved ? "Remove from Saved foods" : "Save to Saved foods"}
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className={item}
              disabled={!ok}
              onClick={() => {
                setMenu(false);
                setDay(today);
                setCopying(true);
              }}
            >
              <Icon name="calendar" />
              Copy to day
            </button>
            <button
              type="button"
              role="menuitem"
              className={`${item} border-t border-border text-bad`}
              disabled={busy}
              onClick={() => {
                setMenu(false);
                onDelete();
              }}
            >
              <Icon name="trash" />
              Delete
            </button>
          </div>
          </div>
        </div>
      )}

      {copying && (
        <div role="dialog" aria-modal="true" aria-label="Copy to day" className="fixed inset-0 z-[60] flex items-end bg-black/40" onClick={() => setCopying(false)}>
          <div ref={panel} className="pb-safe mx-auto w-full max-w-lg space-y-3 rounded-t-2xl bg-bg px-4 pt-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-lg font-bold">Copy to day</h2>
              <button type="button" aria-label="Close" className={roundButton} onClick={() => setCopying(false)}>
                <Icon name="close" />
              </button>
            </div>
            <label className="block">
              <span className="mb-1 block text-xs text-muted">Day</span>
              <input type="date" max={today} className="field min-w-0 appearance-none" value={day} onChange={(e) => setDay(e.target.value)} />
            </label>
            <button
              type="button"
              className="btn-primary w-full"
              disabled={busy || !ok || !day || day > today}
              onClick={() => {
                if (!ok) return;
                setCopying(false);
                onCopy(made, day);
              }}
            >
              Copy
            </button>
          </div>
        </div>
      )}
    </>
  );
}
