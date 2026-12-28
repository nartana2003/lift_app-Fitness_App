"use client";

import { useState } from "react";
import { manualFood } from "@/lib/food/day";
import { uuid } from "@/lib/offline/db";
import { Screen } from "./parts";

const EMPTY = { name: "", kcal: "", weight: "", protein: "", carbs: "", fat: "" };

/** A food typed in by hand. It goes in My foods; `action` also logs or adds one serve. */
export function ManualAdd({
  action,
  busy,
  error,
  onBack,
  onSave,
}: {
  action: string;
  busy: boolean;
  error: string;
  onBack: () => void;
  onSave: (food: NonNullable<ReturnType<typeof manualFood>> & { id: string }) => void;
}) {
  const [values, setValues] = useState(EMPTY);
  // One per form, so saving again after a failure changes the same food.
  const [id] = useState(uuid);
  const food = manualFood(values);

  const field = (key: keyof typeof EMPTY, label: string) => (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs text-muted">{label}</span>
      <input
        className="field"
        inputMode={key === "name" ? undefined : "decimal"}
        maxLength={key === "name" ? 200 : 8}
        value={values[key]}
        onChange={(e) => setValues({ ...values, [key]: e.target.value })}
      />
    </label>
  );

  return (
    <Screen
      title="Manual add"
      onBack={onBack}
      footer={
        <button type="button" className="btn-primary flex-1" disabled={busy || !food} onClick={() => food && onSave({ ...food, id })}>
          {action}
        </button>
      }
    >
      {field("name", "Food name")}
      <div className="grid grid-cols-2 gap-2">
        {field("kcal", "Calories")}
        {field("weight", "Weight, g")}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {field("protein", "Protein, g")}
        {field("carbs", "Carbs, g")}
        {field("fat", "Fat, g")}
      </div>
      <p className="text-xs text-muted">It goes in My foods. Vitamins and minerals won&apos;t count for it.</p>
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
    </Screen>
  );
}
