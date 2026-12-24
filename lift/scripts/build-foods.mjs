/**
 * Builds public/foods.json from the published food tables. Run from lift/:
 *
 *   node scripts/build-foods.mjs <folder>
 *
 * <folder> holds three downloads:
 * - afcd.xlsx: "AFCD Release 3 - Nutrient profiles" from foodstandards.gov.au
 * - sr_legacy.json and survey.json: the unzipped "SR Legacy" and "FNDDS" JSON
 *   files from fdc.nal.usda.gov/download-datasets
 *
 * It stops on a missing column, food or household measure, so a changed
 * download cannot quietly change the app's numbers.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readSheet } from "read-excel-file/node";

const dir = process.argv[2];
if (!dir) throw new Error("usage: node scripts/build-foods.mjs <folder with the downloads>");

const round = (v) => Math.round(v * 1000) / 1000;
const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

// ---------- Australian Food Composition Database ----------

const AFCD_COLUMNS = {
  kcal: "Energy with dietary fibre, equated (kJ)",
  protein: "Protein (g)",
  carbs: "Available carbohydrate, without sugar alcohols (g)",
  fat: "Fat, total (g)",
  fibre: "Total dietary fibre (g)",
  sugar: "Total sugars (g)",
  sodium: "Sodium (Na) (mg)",
  iron: "Iron (Fe) (mg)",
  b12: "Cobalamin (B12) (ug)",
  copper: "Copper (Cu) (mg)",
  zinc: "Zinc (Zn) (mg)",
  calcium: "Calcium (Ca) (mg)",
  magnesium: "Magnesium (Mg) (mg)",
  folate: "Dietary folate equivalents (ug)",
  vitaminC: "Vitamin C (mg)",
  iodine: "Iodine (I) (ug)",
  selenium: "Selenium (Se) (ug)",
  vitaminA: "Vitamin A retinol equivalents (ug)",
  potassium: "Potassium (K) (mg)",
  omega3: "Total long chain omega 3 fatty acids, equated (mg)",
};

async function afcdFoods() {
  const rows = await readSheet(path.join(dir, "afcd.xlsx"), "All solids & liquids per 100 g");
  const headerAt = rows.findIndex((r) => r.some((c) => clean(c) === "Food Name"));
  if (headerAt < 0) throw new Error("AFCD: no header row");
  const header = rows[headerAt].map(clean);
  const column = (name) => {
    const i = header.indexOf(name);
    if (i < 0) throw new Error(`AFCD: no column "${name}"`);
    return i;
  };
  const key = column("Public Food Key");
  const name = column("Food Name");
  const columns = Object.entries(AFCD_COLUMNS).map(([k, label]) => [k, column(label)]);

  return rows
    .slice(headerAt + 1)
    .filter((r) => r[key] && r[name])
    .map((r) => {
      const per100 = {};
      for (const [k, i] of columns) {
        if (typeof r[i] !== "number") continue; // blank: not listed
        per100[k] = round(k === "kcal" ? r[i] / 4.184 : r[i]);
      }
      return { id: `afcd:${clean(r[key])}`, name: clean(r[name]), per100 };
    });
}

// ---------- USDA FoodData Central ----------

const load = (file, key) => JSON.parse(readFileSync(path.join(dir, file), "utf8").replace(/^\uFEFF/, ""))[key];
const usda = new Map(
  [...load("sr_legacy.json", "SRLegacyFoods"), ...load("survey.json", "SurveyFoods")].map((f) => [f.fdcId, f]),
);

const usdaFood = (id) => {
  const food = usda.get(id);
  if (!food) throw new Error(`USDA: no food ${id}`);
  return food;
};

/** Grams in one of the portion with this label (SR Legacy and FNDDS label them differently). */
function portion(id, label) {
  for (const p of usdaFood(id).foodPortions ?? []) {
    if (p.portionDescription === `1 ${label}`) return p.gramWeight;
    if (p.modifier === label && p.amount) return round(p.gramWeight / p.amount);
  }
  throw new Error(`USDA: food ${id} has no portion "${label}"`);
}

const USDA_NUMBERS = {
  kcal: "208",
  protein: "203",
  fat: "204",
  fibre: "291",
  sugar: "269",
  sodium: "307",
  iron: "303",
  b12: "418",
  copper: "312",
  zinc: "309",
  calcium: "301",
  magnesium: "304",
  folate: "435",
  vitaminC: "401",
  selenium: "317",
  vitaminA: "320",
  potassium: "306",
};

function usdaPer100(id) {
  const amounts = new Map(usdaFood(id).foodNutrients.map((n) => [n.nutrient.number, n.amount]));
  const per100 = {};
  for (const [k, number] of Object.entries(USDA_NUMBERS)) {
    const v = amounts.get(number);
    if (typeof v === "number") per100[k] = round(v);
  }
  // USDA carbohydrate includes fibre; the Australian "available carbohydrate" does not.
  const carbs = amounts.get("205");
  if (typeof carbs === "number") per100.carbs = round(Math.max(0, carbs - (amounts.get("291") ?? 0)));
  // EPA, DPA and DHA, listed in grams.
  const omega = ["629", "631", "621"].map((n) => amounts.get(n));
  if (omega.every((v) => typeof v === "number")) per100.omega3 = round(omega.reduce((a, b) => a + b) * 1000);
  return per100;
}

/** Foods the Australian file lacks: [fdcId, name shown, household measures as { unit: USDA label }]. */
const USDA_FOODS = [
  [2707427, "Dal", { cup: "cup" }],
  [2707431, "Lentil curry", { cup: "cup" }],
  [172437, "Toor dal (pigeon peas), cooked, no salt", { cup: "cup" }],
  [172436, "Toor dal (pigeon peas), dry", { cup: "cup" }],
  [172427, "Urad dal (mungo beans), cooked, no salt", { cup: "cup" }],
  [2707389, "Mung beans, cooked", { cup: "cup" }],
  [2707713, "Roti or chapati", { piece: 'medium chappatti or roti (7")' }],
  [2707613, "Naan", { piece: 'Naan (10" dia)' }],
  [2707715, "Paratha", { piece: "paratha" }],
  [2708346, "Idli", { piece: "item" }],
  [2708347, "Dosa, plain", { piece: "small" }],
  [2707430, "Sambar", { cup: "cup" }],
  [2705740, "Paneer", { cup: "cup" }],
  [2709631, "Palak paneer", { cup: "cup" }],
  [2707361, "Black beans, from dried", { cup: "cup" }],
  [2707363, "Black beans, canned", { cup: "cup" }],
  [2707396, "Refried beans", { cup: "cup" }],
  [2708560, "Burrito bowl, chicken", { bowl: "item, any size" }],
  [2708556, "Burrito bowl, beef or pork", { bowl: "item, any size" }],
  [2708559, "Burrito bowl, beef or pork, with beans and rice", { bowl: "item, any size" }],
  [2708516, "Taco, corn tortilla, beef, with beans and cheese", { piece: "small/regular" }],
];

/** Household weights for common Australian foods, borrowed from the closest USDA food. */
const AFCD_UNITS = {
  "Rice, white, boiled or rice cooker, no added salt": { cup: [168878, "cup"] },
  "Rice, brown, boiled, no added salt": { cup: [169704, "cup"] },
  "Lentil, dried, boiled, drained": { cup: [172421, "cup"], tbsp: [172421, "tbsp"] },
  "Bean, red kidney, canned, drained": { cup: [2707383, "cup"] },
  "Chickpea, canned, drained": { cup: [173757, "cup"] },
  "Egg, chicken, whole, hard-boiled": { piece: [173424, "large"] },
  "Egg, chicken, whole, raw": { piece: [173424, "large"] },
  "Banana, cavendish, peeled, raw": { piece: [2709224, "banana"] },
  "Milk, cow, fluid, regular fat (~3.5%)": { cup: [171265, "cup"], tbsp: [171265, "tbsp"] },
  "Yoghurt, natural, regular fat (~3%)": { cup: [171284, "cup (8 fl oz)"] },
  "Oats, rolled, uncooked": { cup: [173904, "cup"] },
  "Oil, olive": { tbsp: [171413, "tablespoon"], tsp: [171413, "tsp"] },
  "Butter, plain, salted": { tbsp: [173410, "tbsp"] },
  "Ghee, clarified butter": { tbsp: [2710168, "tablespoon"] },
  "Bread, from white flour": { slice: [174924, "slice"] },
  "Bread, tortilla, white, commercial": { piece: [2707824, "medium"] },
  "Bread, flat wrap or tortilla, corn, commercial": { piece: [2707823, "medium"] },
  "Taco shell, from corn flour, plain": { piece: [172800, "shell"] },
  "Avocado, hass, raw": { cup: [2709223, "cup"] },
  "Cream, sour, regular fat": { tbsp: [2705614, "tablespoon"] },
  "Cheese, cheddar, natural, regular fat": { cup: [2705709, "cup, shredded"], slice: [2705709, "slice"] },
  "Sauce, salsa, tomato-based, commercial": { cup: [2709736, "cup"], tbsp: [2709736, "tablespoon"] },
};

// ---------- Output ----------

const australian = await afcdFoods();
for (const [name, units] of Object.entries(AFCD_UNITS)) {
  const food = australian.find((f) => f.name === name);
  if (!food) throw new Error(`AFCD: no food "${name}"`);
  food.units = Object.fromEntries(Object.entries(units).map(([unit, [id, label]]) => [unit, portion(id, label)]));
}

const american = USDA_FOODS.map(([id, name, units]) => ({
  id: `usda:${id}`,
  name,
  per100: usdaPer100(id),
  units: Object.fromEntries(Object.entries(units).map(([unit, label]) => [unit, portion(id, label)])),
}));

// Wording required by the FSANZ data licence.
const attribution = [
  "Contains data from the Australian Food Composition Database, Release 3, (c) Food Standards Australia New Zealand, used under a licence based on Creative Commons Attribution-ShareAlike 3.0 Australia: https://www.foodstandards.gov.au/science-data/monitoringnutrients/afcd/datauserlicenceagreement",
  "There are limitations associated with food composition databases. Food composition data used in the database or databases may represent an average of the nutrient content of a particular sample of foods and ingredients, determined at a particular time. The nutrient composition of foods and ingredients can vary substantially between batches and brands because of a number of factors, including changes in season, processing practices and ingredient source, and methods of calculation.",
  "The work is based on Australian data, and Australian data may not be appropriate for use in other countries.",
  "Changes made: a selection of nutrients, energy converted to kilocalories, household measures added, and foods from USDA FoodData Central (public domain, fdc.nal.usda.gov) added.",
];

const foods = [...australian, ...american];
writeFileSync("public/foods.json", JSON.stringify({ attribution, foods }));
writeFileSync(
  "public/foods.LICENCE.txt",
  `foods.json is shared under the same licence as its Australian source data.\n\n${attribution.join("\n\n")}\n`,
);
console.log(`public/foods.json: ${australian.length} Australian and ${american.length} USDA foods`);
