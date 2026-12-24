/**
 * Shapes shared by the food database file (public/foods.json, built by
 * scripts/build-foods.mjs) and the code that reads it.
 */

/** Every tracked value, with the unit it is stored in (per 100 g, per serve or per meal). */
export const NUTRIENTS = {
  kcal: "kcal",
  protein: "g",
  carbs: "g",
  fat: "g",
  fibre: "g",
  sugar: "g",
  sodium: "mg",
  iron: "mg",
  b12: "ug",
  copper: "mg",
  zinc: "mg",
  calcium: "mg",
  magnesium: "mg",
  folate: "ug",
  vitaminC: "mg",
  iodine: "ug",
  selenium: "ug",
  vitaminA: "ug",
  potassium: "mg",
  /** Long chain omega-3 (EPA, DPA and DHA). */
  omega3: "mg",
} as const;

export type NutrientKey = keyof typeof NUTRIENTS;

/** The 13 the user picks from to track. The other nutrients are the macros. */
export const VITAMINS_AND_MINERALS = [
  "iron",
  "b12",
  "copper",
  "zinc",
  "calcium",
  "magnesium",
  "folate",
  "vitaminC",
  "iodine",
  "selenium",
  "vitaminA",
  "potassium",
  "omega3",
] as const satisfies readonly NutrientKey[];

export type VitaminOrMineral = (typeof VITAMINS_AND_MINERALS)[number];

/** A missing key means "not listed", never zero. */
export type Nutrients = Partial<Record<NutrientKey, number>>;

export type Food = {
  /** "afcd:<Public Food Key>" or "usda:<fdcId>". */
  id: string;
  name: string;
  per100: Nutrients;
  /** Grams in one of a household measure, e.g. { cup: 158, piece: 40 }. Absent: grams only. */
  units?: Record<string, number>;
};

export type FoodFile = { attribution: string[]; foods: Food[] };
