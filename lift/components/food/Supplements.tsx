"use client";

// The daily supplements. Each change saves at once and counts from today; past days
// keep their totals (saveFoodSettings). Only rendered once the settings have loaded.
import { useRef, useState } from "react";
import { confirmDialog } from "@/components/ConfirmDialog";
import { Switch } from "@/components/PreferenceControls";
import { NUTRIENT_LABEL, typedNumber, unitOf } from "@/lib/food/day";
import { foodSettings, saveFoodSettings } from "@/lib/food/log";
import { VITAMINS_AND_MINERALS, type Nutrients, type VitaminOrMineral } from "@/lib/food/types";
import { uuid, type Supplement } from "@/lib/offline/db";
import { Icon, Screen } from "./parts";

const MAX_SUPPLEMENTS = 30;

const dose = (nutrients: Nutrients) =>
  VITAMINS_AND_MINERALS.filter((k) => nutrients[k] !== undefined)
    .map((k) => `${NUTRIENT_LABEL[k]} ${nutrients[k]!.toLocaleString("en-US")} ${unitOf(k)}`)
    .join(", ");

export function Supplements({ list, onBack }: { list: Supplement[]; onBack: () => void }) {
  /** The one being added (no `supplement`) or changed. */
  const [editing, setEditing] = useState<{ supplement?: Supplement } | null>(null);
  const [error, setError] = useState("");
  const working = useRef(false);

  /** Changes the stored list, not the one on screen, which may be a moment behind. */
  async function change(make: (list: Supplement[]) => Supplement[]) {
    if (working.current) return;
    working.current = true;
    setError("");
    try {
      await saveFoodSettings({ supplements: make((await foodSettings()).supplements) });
      setEditing(null);
    } catch {
      setError("Could not save this supplement. Check the amounts, then try again.");
    } finally {
      working.current = false;
    }
  }

  const alert = error && (
    <p role="alert" className="text-sm text-bad">
      {error}
    </p>
  );

  if (editing)
    return (
      <SupplementForm
        supplement={editing.supplement}
        alert={alert}
        onBack={() => setEditing(null)}
        onSave={(made) => change((l) => (l.some((s) => s.id === made.id) ? l.map((s) => (s.id === made.id ? made : s)) : [...l, made]))}
        onRemove={async (id) => {
          if (await confirmDialog({ title: "Remove this supplement?", body: "Past days keep it.", confirmLabel: "Remove", destructive: true })) await change((l) => l.filter((s) => s.id !== id));
        }}
      />
    );

  return (
    <Screen
      title="Supplements"
      onBack={onBack}
      footer={
        <button type="button" className="btn-primary flex-1" onClick={onBack}>
          Done
        </button>
      }
    >
      <p className="text-sm text-muted">Counted every day.</p>
      <ul className="divide-y divide-border">
        {list.map((s) => (
          <li key={s.id} className="flex items-center gap-3 py-2">
            <button type="button" className="min-h-11 min-w-0 flex-1 text-left" onClick={() => setEditing({ supplement: s })}>
              <span className="block text-sm font-semibold">{s.name}</span>
              <span className="block text-xs text-muted">{dose(s.nutrients)}</span>
            </button>
            <Switch label={s.name} checked={s.on} onChange={(on) => change((l) => l.map((x) => (x.id === s.id ? { ...x, on } : x)))} />
          </li>
        ))}
      </ul>
      {list.length < MAX_SUPPLEMENTS && (
        <button type="button" className="btn-ghost w-full" onClick={() => setEditing({})}>
          <Icon name="plus" className="size-4" />
          Add supplement
        </button>
      )}
      {alert}
    </Screen>
  );
}

function SupplementForm({
  supplement,
  alert,
  onBack,
  onSave,
  onRemove,
}: {
  supplement?: Supplement;
  alert: React.ReactNode;
  onBack: () => void;
  onSave: (s: Supplement) => void;
  onRemove: (id: string) => void;
}) {
  const [name, setName] = useState(supplement?.name ?? "");
  const [amounts, setAmounts] = useState<Partial<Record<VitaminOrMineral, string>>>(() =>
    Object.fromEntries(VITAMINS_AND_MINERALS.filter((k) => supplement?.nutrients[k] !== undefined).map((k) => [k, String(supplement!.nutrients[k])])),
  );

  const filled = VITAMINS_AND_MINERALS.filter((k) => amounts[k]?.trim());
  const values = filled.map((k) => typedNumber(amounts[k]!));
  const ok = !!name.trim() && filled.length > 0 && values.every((v) => v !== undefined && v > 0 && v <= 1_000_000);

  return (
    <Screen
      title={supplement ? "Edit supplement" : "Add supplement"}
      onBack={onBack}
      footer={
        <>
          {supplement && (
            <button type="button" className="btn-ghost flex-1 text-bad" onClick={() => onRemove(supplement.id)}>
              Remove
            </button>
          )}
          <button
            type="button"
            className="btn-primary flex-1"
            disabled={!ok}
            onClick={() =>
              ok &&
              onSave({
                id: supplement?.id ?? uuid(),
                name: name.trim(),
                on: supplement?.on ?? true,
                nutrients: Object.fromEntries(filled.map((k, i) => [k, values[i]!])),
              })
            }
          >
            Save
          </button>
        </>
      }
    >
      <label className="block">
        <span className="mb-1 block text-xs text-muted">Name</span>
        <input className="field" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <p className="text-sm text-muted">What one day&apos;s dose holds, from the label. Leave the rest blank.</p>
      {VITAMINS_AND_MINERALS.map((k) => (
        <label key={k} className="flex items-center justify-between gap-3">
          <span className="text-sm font-semibold">
            {NUTRIENT_LABEL[k]}, {unitOf(k)}
          </span>
          <input inputMode="decimal" className="field-compact w-28 text-right" value={amounts[k] ?? ""} onChange={(e) => setAmounts({ ...amounts, [k]: e.target.value })} />
        </label>
      ))}
      {alert}
    </Screen>
  );
}
