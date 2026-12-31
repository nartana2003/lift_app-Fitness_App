/**
 * Builds public/foods.json from the published food tables. Run from lift/:
 *
 *   node scripts/build-foods.mjs <folder>
 *
 * <folder> holds three downloads:
 * - afcd.xlsx: "AFCD Release 3 - Nutrient profiles" from foodstandards.gov.au
 * - sr_legacy.json and survey.json: the unzipped "SR Legacy" and "FNDDS" JSON
 *   files from fdc.nal.usda.gov/download-datasets
 * afcd.xlsx may be left out to add USDA foods only.
 *
 * It stops on a missing column, food or household measure, so a changed
 * download cannot quietly change the app's numbers.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readSheet } from "read-excel-file/node";
import { EVERYDAY_FOODS, EVERYDAY_NAMES, EVERYDAY_UNITS, PIECE_GRAMS } from "./everyday-foods.mjs";
import { addHouseholdMeasures } from "./household-measures.mjs";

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
  [174950, "Butter cookie, Danish style, from a packet", { piece: "cookie" }],
  [2708516, "Taco, corn tortilla, beef, with beans and cheese", { piece: "small/regular" }],
];

/**
 * Whole dishes the Australian file has no equivalent of (sushi, pho, ramen, biryani,
 * falafel and so on), by fdcId. The Australian entry wins wherever both have a food, so
 * check a new one against it first. Names and household measures come from USDA.
 */
const USDA_DISHES = [
  2708700, 2708702, 2708703, 2708704, 2708705, 2708706, 2708707, 2708708, 2708724, 2708725,
  2708959, 2708960, 2708961, 2708962, 2708963, 2708964, 2708965, 2708966, 2708969, 2708971,
  2707124, 2707125, 2707136, 2707282, 2707455, 2709153, 2709154, 2709155, 2709157, 2709158,
  2709160, 2710110, 2708798, 2708799, 2708800, 2708803, 2708802, 2708804, 2708805, 2708806,
  2708807, 2708796, 2708797, 2706687, 2706607, 2706798, 2708951, 2708953, 2708954, 2708956,
  2708955, 2706387, 2706433, 2706401, 2706435, 2706456, 2706443, 2706444, 2706794, 2706796,
  2706797, 2706795, 2706743, 2706857, 2706763, 2706738, 2706740, 2706741, 2706764, 2706739,
  2706751, 2706790, 2706737, 2706777, 2706853, 2706865, 2707476, 2706536, 2706542, 2706488,
  2706497, 2706557, 2706392, 2706408, 2706386, 2707194, 2707448, 2707465, 2707467, 2707470,
  2707472, 2707473, 2707469, 2707545, 2707408, 2707395, 2707411, 2707432, 2707480, 2708990,
  2708994, 2708992, 2708505, 2708507, 2708561, 2708562, 2708563, 2708564, 2708558, 2708566,
  2708568, 2708569, 2708571, 2708573, 2708574, 2708585, 2708587, 2708589, 2708591, 2708592,
  2708593, 2708594, 2708600, 2708601, 2708604, 2708605, 2708606, 2708607, 2708610, 2706750,
  2708508, 2708509, 2708510, 2708515, 2708517, 2708519, 2708521, 2708522, 2708524, 2708526,
  2708528, 2708529, 2708535, 2708536, 2708538, 2708543, 2708544, 2708546, 2708547, 2708549,
  2708576, 2708578, 2708580, 2708582, 2706490, 2706538, 2708985, 2706711, 2706727, 2708950,
  2708957, 2708981, 2708983, 2708984, 2709032, 2709077, 2709078, 2709084, 2709064, 2709071,
  2708722, 2708721, 2708753, 2708759, 2708757, 2708767, 2708765, 2708771, 2708773, 2708785,
  2708787, 2708791, 2708777, 2708775, 2708795, 2708927, 2708833, 2708841, 2708855, 2708867,
  2708873, 2708932, 2708942, 2708946, 2708811, 2708821, 2706369, 2706371, 2706373, 2706375,
  2706388, 2706389, 2706437, 2706438, 2706460, 2706461, 2706474, 2706486, 2706499, 2706501,
  2706519, 2706730, 2706783, 2706780, 2706855, 2706962, 2706463, 2710065, 2710066, 2710067,
  2710068, 2708720, 2708729, 2708730, 2708709, 2708711, 2708713, 2708710, 2709131, 2705448,
  2707546, 2709307, 2710175, 2710178, 2707438, 2707439, 2707436, 2707440, 174272, 172467,
  2710077, 2710100, 2707462, 2707463, 2710114, 2709149, 2710105, 2709718, 2710508, 2705513,
  2705514, 2705515, 2709334, 2710146, 2708044, 2708070, 2705702, 2705700, 2705637, 2705455,
  2710741, 2710743, 2708127, 2707796, 2709558, 168200, 2709819, 2710732,
];

/** USDA's words for "no particular kind", which only get in the way of a name. */
const tidy = (name) => clean(name).replace(/, NFS$|, NS as to [^,]*$/, "").replace(/^Nutritional powder mix/, "Protein powder mix");

/** Each unit the app shows, with the USDA portion labels that mean it, best first. */
const DISH_UNITS = {
  cup: ["cup"],
  piece: ["piece", "item, any size", "small/regular", "medium", "egg roll", "enchilada, any size", "fajita", "shishkabob"],
  slice: ["slice"],
  tbsp: ["tablespoon"],
};

function dishUnits(id, wanted = DISH_UNITS) {
  const weights = new Map((usdaFood(id).foodPortions ?? []).map((p) => [p.portionDescription, p.gramWeight]));
  const units = {};
  for (const [unit, labels] of Object.entries(wanted)) {
    const label = labels.find((l) => weights.get(`1 ${l}`) > 0);
    if (label) units[unit] = weights.get(`1 ${label}`);
  }
  return Object.keys(units).length ? units : undefined;
}

/** A drink is measured in cups of 8 fl oz: its "medium" is a shop's size, not a piece. */
function everydayUnits(id) {
  const units = dishUnits(id, EVERYDAY_UNITS);
  const grams = (pattern) => (usdaFood(id).foodPortions ?? []).find((p) => pattern.test(p.portionDescription))?.gramWeight;
  const ounce = grams(/^1 fl oz( \(no ice\))?$/);
  if (!ounce) return units;
  const { piece, ...rest } = { cup: ounce * 8, ...units };
  return piece && piece !== grams(/^1 medium$/) ? { ...rest, piece } : rest;
}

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

// Without the AFCD workbook, the Australian foods already built are kept as they are.
const australian = existsSync(path.join(dir, "afcd.xlsx"))
  ? await afcdFoods()
  : JSON.parse(readFileSync("public/foods.json", "utf8")).foods.filter((f) => f.id.startsWith("afcd:"));
for (const [name, units] of Object.entries(AFCD_UNITS)) {
  const food = australian.find((f) => f.name === name);
  if (!food) throw new Error(`AFCD: no food "${name}"`);
  food.units = Object.fromEntries(Object.entries(units).map(([unit, [id, label]]) => [unit, portion(id, label)]));
}
addHouseholdMeasures(australian);

const american = USDA_FOODS.map(([id, name, units]) => ({
  id: `usda:${id}`,
  name,
  per100: usdaPer100(id),
  units: Object.fromEntries(Object.entries(units).map(([unit, label]) => [unit, portion(id, label)])),
}));
const dishes = USDA_DISHES.map((id) => ({ id: `usda:${id}`, name: tidy(usdaFood(id).description), per100: usdaPer100(id), units: dishUnits(id) }));
const everyday = EVERYDAY_FOODS.map((id) => ({ id: `usda:${id}`, name: EVERYDAY_NAMES[id] ?? tidy(usdaFood(id).description), per100: usdaPer100(id), units: everydayUnits(id) }));

// Wording required by the FSANZ data licence.
const attribution = [
  "Contains data from the Australian Food Composition Database, Release 3, (c) Food Standards Australia New Zealand, used under a licence based on Creative Commons Attribution-ShareAlike 3.0 Australia: https://www.foodstandards.gov.au/science-data/monitoringnutrients/afcd/datauserlicenceagreement",
  "There are limitations associated with food composition databases. Food composition data used in the database or databases may represent an average of the nutrient content of a particular sample of foods and ingredients, determined at a particular time. The nutrient composition of foods and ingredients can vary substantially between batches and brands because of a number of factors, including changes in season, processing practices and ingredient source, and methods of calculation.",
  "The work is based on Australian data, and Australian data may not be appropriate for use in other countries.",
  "Changes made: a selection of nutrients, energy converted to kilocalories, household measures added, and foods from USDA FoodData Central (public domain, fdc.nal.usda.gov) added.",
];

for (const food of [...american, ...everyday]) {
  const grams = PIECE_GRAMS[food.id.slice("usda:".length)];
  if (grams) food.units = { ...food.units, piece: grams };
}

const foods = [...australian, ...american, ...dishes, ...everyday];
writeFileSync("public/foods.json", JSON.stringify({ attribution, foods }));
writeFileSync(
  "public/foods.LICENCE.txt",
  `foods.json is shared under the same licence as its Australian source data.\n\n${attribution.join("\n\n")}\n`,
);
console.log(`public/foods.json: ${australian.length} Australian and ${american.length + dishes.length + everyday.length} USDA foods`);
