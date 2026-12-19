// Weights are always stored in kg. These helpers convert for display and input.

export type Unit = "kg" | "lb";

const LB_PER_KG = 2.2046226218;

export const toDisplay = (kg: number, unit: Unit): number => (unit === "lb" ? kg * LB_PER_KG : kg);
export const fromDisplay = (v: number, unit: Unit): number => (unit === "lb" ? v / LB_PER_KG : v);

export const round1 = (n: number) => Math.round(n * 10) / 10;

/** "62.5kg" / "137.8lb" */
export const fmtWeight = (kg: number, unit: Unit) => `${round1(toDisplay(kg, unit))}${unit}`;

/** Number only, rounded to 1 decimal, in the display unit. */
export const dispNum = (kg: number, unit: Unit) => round1(toDisplay(kg, unit));

const CM_PER_IN = 2.54;

/** Height in cm as whole feet and inches (inches to 1 decimal). */
export function cmToFtIn(cm: number): { ft: number; inches: number } {
  // Rounding the total inches first means the remainder is always below 12.
  const total = round1(cm / CM_PER_IN);
  const ft = Math.floor(total / 12);
  return { ft, inches: round1(total - ft * 12) };
}

/** Feet and inches back to cm, rounded to 1 decimal. */
export const ftInToCm = (ft: number, inches: number): number => round1((ft * 12 + inches) * CM_PER_IN);

/** "1,234kg" for big totals such as volume. */
export const fmtVolume = (kg: number, unit: Unit) => `${Math.round(toDisplay(kg, unit)).toLocaleString()}${unit}`;
