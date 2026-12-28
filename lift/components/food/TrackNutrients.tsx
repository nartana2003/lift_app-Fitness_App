"use client";

// Which of the 13 vitamins and minerals to track. Each switch saves at once. The choice
// applies to the Food tab, the meal screens and Progress; every value is stored either way.
import { useRef, useState } from "react";
import { Switch } from "@/components/PreferenceControls";
import { NUTRIENT_LABEL, unitOf } from "@/lib/food/day";
import { foodSettings, saveFoodSettings } from "@/lib/food/log";
import type { Targets } from "@/lib/food/targets";
import { VITAMINS_AND_MINERALS, type VitaminOrMineral } from "@/lib/food/types";
import { Screen } from "./parts";

export function TrackNutrients({ tracked, targets, onBack }: { tracked: readonly VitaminOrMineral[]; targets: Targets | undefined; onBack: () => void }) {
  const [error, setError] = useState("");
  const working = useRef(false);

  async function toggle(key: VitaminOrMineral, on: boolean) {
    if (working.current) return;
    working.current = true;
    setError("");
    try {
      // Changes the stored list, not the one on screen, which may be a moment behind.
      const stored = (await foodSettings()).tracked;
      await saveFoodSettings({ tracked: VITAMINS_AND_MINERALS.filter((k) => (k === key ? on : stored.includes(k))) });
    } catch {
      setError("Could not save this change. Try again.");
    } finally {
      working.current = false;
    }
  }

  return (
    <Screen
      title="What to track"
      onBack={onBack}
      footer={
        <button type="button" className="btn-primary flex-1" onClick={onBack}>
          Done
        </button>
      }
    >
      <p className="text-sm text-muted">
        {tracked.length} of {VITAMINS_AND_MINERALS.length} on. Everything is still saved, so you can turn one on later.
      </p>
      <ul className="divide-y divide-border">
        {VITAMINS_AND_MINERALS.map((k) => (
          <li key={k} className="flex min-h-14 items-center justify-between gap-3 py-2">
            <span className="min-w-0 font-semibold">{NUTRIENT_LABEL[k]}</span>
            <span className="flex items-center gap-3">
              {targets && (
                <span className="whitespace-nowrap text-sm text-muted">
                  {targets[k].toLocaleString("en-US")} {unitOf(k)} a day
                </span>
              )}
              <Switch label={NUTRIENT_LABEL[k]} checked={tracked.includes(k)} onChange={(on) => toggle(k, on)} />
            </span>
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
