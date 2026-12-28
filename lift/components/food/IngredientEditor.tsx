"use client";

import { useState } from "react";
import { describeAmount, fmtNutrient, ingredientOf, round2, typedNumber, type PickedFood } from "@/lib/food/day";
import { GRAMS_PER_OZ, nutrientsFor, sumNutrients } from "@/lib/food/maths";
import type { MealIngredient } from "@/lib/offline/db";
import { Icon, NutrientCard, roundButton, Screen } from "./parts";

const UNIT_LABEL: Record<string, string> = { g: "g", oz: "Oz", cup: "Cup", piece: "Piece", tbsp: "Tbsp", tsp: "Tsp", slice: "Slice", bowl: "Bowl", serve: "Serve" };

/** The most one ingredient may weigh; the sync rules refuse more. */
const MAX_GRAMS = 100_000;

/** Amount and unit of one food. Nothing changes until Done. */
export function IngredientEditor({
  food,
  start,
  onBack,
  onDone,
  onRemove,
}: {
  food: PickedFood;
  start: Pick<MealIngredient, "amount" | "unit"> & { rough?: boolean };
  onBack: () => void;
  onDone: (ingredient: MealIngredient) => void;
  /** Given for an ingredient already in the meal. */
  onRemove?: () => void;
}) {
  const [unit, setUnit] = useState(start.unit);
  const [text, setText] = useState(String(round2(start.amount)));
  const [touched, setTouched] = useState(false);

  // Untouched, the ingredient keeps its unrounded amount.
  const amount = touched ? (typedNumber(text) ?? NaN) : start.amount;
  const made = text.trim() ? ingredientOf(food, amount, unit) : undefined;
  const ok = !!made && made.grams > 0 && made.grams <= MAX_GRAMS && made.amount <= MAX_GRAMS;
  const totals = sumNutrients(ok ? [nutrientsFor(food.per100, made.grams)] : []);

  const choose = (next: string) => {
    if (next === unit) return;
    // A weight carries over; a household measure starts at one.
    const grams = made?.grams ?? 100;
    setText(String(next === "g" ? Math.round(grams) : next === "oz" ? round2(grams / GRAMS_PER_OZ) : 1));
    setUnit(next);
    setTouched(true);
  };

  const iron = food.per100.iron;

  return (
    <Screen
      title="Edit ingredient"
      onBack={onBack}
      right={
        onRemove && (
          <button type="button" className={roundButton} aria-label="Remove ingredient" onClick={onRemove}>
            <Icon name="trash" />
          </button>
        )
      }
      footer={
        <button type="button" className="btn-primary flex-1" disabled={!ok} onClick={() => ok && onDone({ ...made, rough: !touched && !!start.rough })}>
          Done
        </button>
      }
    >
      <h3 className="text-2xl font-bold">{food.name}</h3>
      <p className="font-semibold">Measurement</p>
      <div role="group" aria-label="Measurement" className="flex flex-wrap gap-2">
        {["g", "oz", ...Object.keys(food.units ?? {})].map((u) => (
          <button key={u} type="button" aria-pressed={u === unit} className={`min-h-11 min-w-14 ${u === unit ? "chip-on" : "chip"}`} onClick={() => choose(u)}>
            {UNIT_LABEL[u] ?? u}
          </button>
        ))}
      </div>
      <label className="flex items-center justify-between gap-3">
        <span className="font-semibold">Amount</span>
        <input
          inputMode="decimal"
          className="field-compact w-28 py-2.5 text-right"
          value={text}
          onFocus={(e) => e.target.select()}
          onChange={(e) => {
            setText(e.target.value);
            setTouched(true);
          }}
        />
      </label>
      {ok && unit !== "g" && (
        <p className="text-right text-xs text-muted">
          {describeAmount(made)} is {Math.round(made.grams)} g
        </p>
      )}
      <NutrientCard totals={totals} k="kcal" foods={ok ? 1 : 0} />
      <div className="grid grid-cols-3 gap-2">
        {(["protein", "carbs", "fat"] as const).map((k) => (
          <NutrientCard key={k} totals={totals} k={k} foods={ok ? 1 : 0} />
        ))}
      </div>
      <p className="text-center text-xs text-muted">
        {iron === undefined
          ? "Iron: not listed"
          : `Iron: ${fmtNutrient("iron", iron)} per 100 g${ok ? `, so ${fmtNutrient("iron", totals.total.iron)} in ${Math.round(made.grams)} g` : ""}`}
      </p>
    </Screen>
  );
}
