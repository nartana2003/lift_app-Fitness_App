// Daily vitamin and mineral targets by age and sex: the Australian and New Zealand
// Nutrient Reference Values (NHMRC), the RDI, or the adequate intake where there is
// none (copper, potassium, omega-3). Not for pregnancy or breastfeeding.
import type { Gender } from "../profile";
import type { VitaminOrMineral } from "./types";

export type Targets = Record<VitaminOrMineral, number>;

/** The age in whole years on `today` (both YYYY-MM-DD), or undefined without a birth date. */
export function ageOn(birthDate: string, today: string): number | undefined {
  const born = /^(\d{4})-(\d{2}-\d{2})$/.exec(birthDate);
  if (!born) return undefined;
  const age = Number(today.slice(0, 4)) - Number(born[1]) - (today.slice(5) < born[2] ? 1 : 0);
  return age >= 0 ? age : undefined;
}

/** Undefined when sex is not male or female, or the age is unknown or under 14. */
export function dailyTargets(gender: Gender | "", birthDate: string, today: string): Targets | undefined {
  const age = ageOn(birthDate, today);
  if ((gender !== "male" && gender !== "female") || age === undefined || age < 14) return undefined;
  const male = gender === "male";
  const teen = age < 19;
  return {
    iron: teen ? (male ? 11 : 15) : male || age > 50 ? 8 : 18,
    b12: 2.4,
    copper: teen ? (male ? 1.5 : 1.1) : male ? 1.7 : 1.2,
    zinc: teen ? (male ? 13 : 7) : male ? 14 : 8,
    calcium: teen || age > 70 || (!male && age > 50) ? 1300 : 1000,
    magnesium: teen ? (male ? 410 : 360) : age <= 30 ? (male ? 400 : 310) : male ? 420 : 320,
    folate: 400,
    vitaminC: teen ? 40 : 45,
    iodine: 150,
    selenium: male ? 70 : 60,
    vitaminA: male ? 900 : 700,
    potassium: teen ? (male ? 3600 : 2600) : male ? 3800 : 2800,
    omega3: teen ? (male ? 125 : 85) : male ? 160 : 90,
  };
}
