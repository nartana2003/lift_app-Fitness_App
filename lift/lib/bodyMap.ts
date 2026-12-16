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

/** Light → dark shades; the library picks `colors[frequency - 1]`. */
export const INTENSITY_COLORS = ["#9ca3af", "#6b7280", "#374151", "#111111"];

/**
 * 1-4 shade for sets per week (0 = not worked). 10 sets per muscle per week is the ACSM 2026
 * position stand figure and matches the Weekly goals target; the lower cut-off of 4 and the top
 * cut-off of 15 are conventions, not published thresholds.
 */
export function intensityLevel(setsPerWeek: number): number {
  return setsPerWeek <= 0 ? 0 : setsPerWeek < 4 ? 1 : setsPerWeek < 10 ? 2 : setsPerWeek < 15 ? 3 : 4;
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
 * muscle `level` times, which is how the library counts it.
 */
export function bodyMapData(setsByGroup: Record<string, number>, view: BodyView): IExerciseData[] {
  const out: IExerciseData[] = [];
  for (const [group, sets] of Object.entries(setsByGroup)) {
    const map = GROUP_MAP[group as MuscleGroup];
    const level = intensityLevel(sets);
    if (!map || level === 0 || map.view !== view) continue;
    for (let i = 0; i < level; i++) out.push({ name: `${group}-${i}`, muscles: map.muscles });
  }
  return out;
}
