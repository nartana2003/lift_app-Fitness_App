// Maps our muscle groups onto react-body-highlighter's muscles + which side of the body they show on.
import type { IExerciseData, Muscle } from "react-body-highlighter";
import type { MuscleGroup } from "./muscles";

export type BodyView = "anterior" | "posterior";

export const GROUP_MAP: Record<MuscleGroup, { view: BodyView; muscles: Muscle[] }> = {
  Chest: { view: "anterior", muscles: ["chest"] },
  Back: { view: "posterior", muscles: ["upper-back"] },
  Lats: { view: "posterior", muscles: ["upper-back"] },
  Traps: { view: "posterior", muscles: ["trapezius"] },
  "Lower back": { view: "posterior", muscles: ["lower-back"] },
  Shoulders: { view: "anterior", muscles: ["front-deltoids", "back-deltoids"] },
  Biceps: { view: "anterior", muscles: ["biceps"] },
  Triceps: { view: "posterior", muscles: ["triceps"] },
  Forearms: { view: "anterior", muscles: ["forearm"] },
  "Abs/Core": { view: "anterior", muscles: ["abs", "obliques"] },
  Quads: { view: "anterior", muscles: ["quadriceps"] },
  Hamstrings: { view: "posterior", muscles: ["hamstring"] },
  Glutes: { view: "posterior", muscles: ["gluteal"] },
  "Hips/Adductors/Abductors": { view: "anterior", muscles: ["adductor", "abductors"] },
  Calves: { view: "posterior", muscles: ["calves"] },
  Neck: { view: "anterior", muscles: ["neck"] },
};

/**
 * Library data for muscles worked as the main or as a second muscle: `colors[1]` (primary)
 * and `colors[0]` (secondary) of highlightedColors. Primary wins on a shared body part.
 */
export function roleMapData(primary: readonly string[], secondary: readonly string[], view: BodyView): IExerciseData[] {
  const on = (groups: readonly string[]) => groups.flatMap((g) => (GROUP_MAP[g as MuscleGroup]?.view === view ? GROUP_MAP[g as MuscleGroup].muscles : []));
  const main = new Set(on(primary));
  const second = new Set(on(secondary).filter((m) => !main.has(m)));
  // The library picks the colour by how often a muscle appears.
  return [
    ...[...main].flatMap((m) => [0, 1].map((i) => ({ name: `${m}-${i}`, muscles: [m] }))),
    ...[...second].map((m) => ({ name: m, muscles: [m] })),
  ];
}

/** Light → dark shades; the library picks `colors[frequency - 1]`. */
export const INTENSITY_COLORS = ["#9ca3af", "#6b7280", "#374151", "#111111"];

/**
 * 1-4 shade for sets per week (0 = not worked). With the muscle's weekly target, the shade is the
 * share of it done: under a third = 1, under two thirds = 2, under the target = 3, target met or
 * beaten = 4. Without a target (0 or missing) it falls back to fixed steps: 10 sets per muscle per
 * week is the ACSM 2026 position stand figure; the lower cut-off of 4 and the top cut-off of 15 are
 * conventions, not published thresholds.
 */
export function intensityLevel(setsPerWeek: number, weeklyTarget?: number): number {
  if (setsPerWeek <= 0) return 0;
  if (weeklyTarget && weeklyTarget > 0) {
    const share = setsPerWeek / weeklyTarget;
    return share < 1 / 3 ? 1 : share < 2 / 3 ? 2 : share < 1 ? 3 : 4;
  }
  return setsPerWeek < 4 ? 1 : setsPerWeek < 10 ? 2 : setsPerWeek < 15 ? 3 : 4;
}

/**
 * Month sets scaled to sets per week. A past month uses its full length; the current month uses
 * the days elapsed so far (including today) so early days do not look low.
 */
export function monthSetsPerWeek(setsByGroup: Record<string, number>, monthStart: Date, now: Date): Record<string, number> {
  const daysInMonth = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0).getDate();
  const isCurrent = monthStart.getFullYear() === now.getFullYear() && monthStart.getMonth() === now.getMonth();
  const days = isCurrent ? Math.min(now.getDate(), daysInMonth) : daysInMonth;
  return Object.fromEntries(Object.entries(setsByGroup).map(([g, n]) => [g, n / (days / 7)]));
}

/**
 * Library data for a set of muscle groups. Frequency (= shade) is expressed by repeating a
 * muscle `level` times, which is how the library counts it. Groups that share a library muscle
 * (Back and Lats) take the highest level, so the count never passes 4. `targets` are weekly sets
 * per muscle group; a group without one uses the fixed steps.
 */
export function bodyMapData(setsByGroup: Record<string, number>, view: BodyView, targets?: Partial<Record<string, number>>): IExerciseData[] {
  const levels = new Map<Muscle, number>();
  for (const [group, sets] of Object.entries(setsByGroup)) {
    const map = GROUP_MAP[group as MuscleGroup];
    const level = intensityLevel(sets, targets?.[group]);
    if (!map || level === 0 || map.view !== view) continue;
    for (const m of map.muscles) levels.set(m, Math.max(levels.get(m) ?? 0, level));
  }
  const out: IExerciseData[] = [];
  for (const [muscle, level] of levels) {
    for (let i = 0; i < level; i++) out.push({ name: `${muscle}-${i}`, muscles: [muscle] });
  }
  return out;
}
