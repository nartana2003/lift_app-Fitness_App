"use client";

import { describeAmount, fmtNutrient, mealTotals, typedNumber } from "@/lib/food/day";
import type { MealIngredient } from "@/lib/offline/db";
import { Icon, NutrientCard, Screen } from "./parts";

export type DishDraft = { name: string; serves: string; ingredients: MealIngredient[] };

/** A home-cooked dish: everything that went in, and how many serves it makes. */
export function NewDish({
  dish,
  busy,
  error,
  onChange,
  onBack,
  onAdd,
  onIngredient,
  onSave,
}: {
  dish: DishDraft;
  busy: boolean;
  error: string;
  onChange: (dish: DishDraft) => void;
  onBack: () => void;
  onAdd: () => void;
  onIngredient: (index: number) => void;
  onSave: (serves: number) => void;
}) {
  const serves = typedNumber(dish.serves);
  const servesOk = !!serves && serves <= 100;
  const ok = !!dish.name.trim() && servesOk && dish.ingredients.length > 0;
  const totals = mealTotals({ ingredients: dish.ingredients, serves: servesOk ? 1 / serves : 0 });

  return (
    <Screen
      title="New dish"
      onBack={onBack}
      footer={
        <button type="button" className="btn-primary flex-1" disabled={busy || !ok} onClick={() => ok && onSave(serves)}>
          Save dish
        </button>
      }
    >
      <label className="block">
        <span className="mb-1 block text-xs text-muted">Dish name</span>
        <input className="field" maxLength={200} value={dish.name} onChange={(e) => onChange({ ...dish, name: e.target.value })} />
      </label>
      <label className="flex items-center justify-between gap-3">
        <span className="text-sm font-semibold">Serves it makes</span>
        <input inputMode="decimal" className="field-compact w-24 text-right" value={dish.serves} onChange={(e) => onChange({ ...dish, serves: e.target.value })} />
      </label>
      {servesOk && dish.ingredients.length > 0 && (
        <>
          <p className="text-sm font-semibold">One serve</p>
          <div className="grid grid-cols-2 gap-2">
            <NutrientCard totals={totals} k="kcal" foods={dish.ingredients.length} />
            <NutrientCard totals={totals} k="protein" foods={dish.ingredients.length} />
          </div>
        </>
      )}
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-bold">Ingredients</h3>
        <button type="button" className="flex min-h-11 items-center gap-1 text-sm font-semibold" onClick={onAdd}>
          <Icon name="plus" className="size-4" />
          Add ingredient
        </button>
      </div>
      {dish.ingredients.length === 0 && <p className="text-sm text-muted">Add everything that went in.</p>}
      <ul className="divide-y divide-border">
        {dish.ingredients.map((ing, i) => (
          <li key={i}>
            <button type="button" className="flex min-h-12 w-full items-center gap-3 py-2 text-left" onClick={() => onIngredient(i)}>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">{ing.name}</span>
                <span className="block text-xs text-muted">
                  {describeAmount(ing)}, {ing.per100.kcal === undefined ? "calories not listed" : fmtNutrient("kcal", (ing.per100.kcal * ing.grams) / 100)}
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
