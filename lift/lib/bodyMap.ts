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
 * 1–4 shade for sets per week (0 = not worked). The 10 is the ACSM 2026 weekly target and matches
 * the Weekly goals card; the lower cut-off of 4 and the top cut-off of 15 are conventions, not
 * published thresholds (15 keeps the darkest shade reachable).
 */
export function intensityLevel(setsPerWeek: number): number {
  return setsPerWeek <= 0 ? 0 : setsPerWeek < 4 ? 1 : setsPerWeek < 10 ? 2 : setsPerWeek < 15 ? 3 : 4;
}

/**
 * Weeks to divide a month's sets by: days in the month / 7, or days elapsed so far (including
 * today) / 7 for the current month.
 */
export function weeksInMonth(monthStart: Date, now: Date = new Date()): number {
  const daysInMonth = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0).getDate();
  const sameMonth = now.getFullYear() === monthStart.getFullYear() && now.getMonth() === monthStart.getMonth();
  return (sameMonth ? now.getDate() : daysInMonth) / 7;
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
