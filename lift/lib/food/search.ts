/** Lower-case words without accents or punctuation. */
function words(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/[\p{M}'\u2019]/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** What people type for what the Australian database calls it. Whole words only. */
const SAME_AS: readonly [RegExp, string][] = [
  [/\byogh?urts?\b/g, "yoghurt"],
  // The database has no Greek yoghurt: natural is the nearest, and its name says so.
  [/\bgreek yoghurt\b/g, "natural yoghurt"],
  [/^flat whites?$/g, "coffee flat white"],
  [/\bweetbix\b/g, "weet bix"],
  [/\bbell peppers?\b/g, "capsicum"],
  [/\bcilantro\b/g, "coriander"],
  [/\bcourgettes?\b/g, "zucchini"],
  [/\baubergines?\b/g, "eggplant"],
  [/\bshrimps?\b/g, "prawn"],
  [/\bgarbanzos?( beans?)?\b/g, "chickpea"],
  [/\bdonuts?\b/g, "doughnut"],
  [/\bbutter (cookie|biscuit)s?\b/g, "butter cookie"],
  // The database's name for it is "Cookie, butter or sugar".
  [/\bsugar (cookie|biscuit)s?\b/g, "butter sugar cookie"],
  [/^(hot )?fries$/g, "french fries"],
  [/\bmilkshakes?\b/g, "milk shake"],
  [/\bketchup\b/g, "tomato sauce"],
  [/\bmac (and|n) cheese\b/g, "macaroni cheese"],
  [/\bground (beef|lamb|pork|chicken|turkey)\b/g, "$1 mince"],
];

/** The words to look for. "cooked" is left out beside others: cooked foods come first anyway. */
function wantedWords(query: string): string[] {
  const all = words(SAME_AS.reduce((text, [from, to]) => text.replace(from, to), words(query).join(" ")));
  const rest = all.filter((w) => w !== "cooked");
  return rest.length ? rest : all;
}

/** The word and its likely singulars: the database says "Egg" and "Bean" where people type plurals. */
function forms(word: string): string[] {
  const out = [word];
  if (word.length > 3 && word.endsWith("s")) out.push(word.slice(0, -1));
  if (word.length > 4 && word.endsWith("oes")) out.push(word.slice(0, -2));
  if (word.length > 4 && word.endsWith("ies")) out.push(`${word.slice(0, -3)}y`);
  return out;
}

/** 3 whole word, 2 start of a word, 1 inside a word, 0 no match. */
function quality(wanted: string[], name: string[]): number {
  let best = 0;
  for (const form of wanted) {
    for (const word of name) {
      if (word === form) return 3;
      if (word.startsWith(form)) best = 2;
      else if (best === 0 && word.includes(form)) best = 1;
    }
  }
  return best;
}

/** Foods eaten cooked, by any word of the name. Oats are not here: they are weighed dry. */
const EATEN_COOKED = new Set(
  "chicken turkey duck beef veal lamb mutton pork kangaroo goat sausage egg fish salmon barramundi snapper cod trout tuna prawn rice pasta noodle quinoa couscous lentil bean chickpea potato".split(" "),
);
const UNCOOKED = ["raw", "uncooked"];
const COOKED = ["boiled", "cooked"];
/** A made-up version of a food, below the plain one: "Rice, fried, with pork". */
const MADE_UP = ["fried", "with", "meatless", "flavoured"];
/** A changed version of a food, below the standard one: "Milk, reduced fat". */
const CHANGED = ["reduced", "low", "light", "skim", "added"];
/** Forms hardly ever eaten as they are. */
const DRY = ["dry", "dried", "powder", "chip", "human"];

/** Whether the name is a form people seldom mean, unless they typed the word for it. */
function seldomMeant(name: string[], wanted: string[][]): boolean {
  const asked = (word: string) => wanted.some((w) => w.includes(word));
  const has = (list: string[]) => name.some((w) => list.includes(w)) && !list.some(asked);
  return (has(DRY) && !name.some((w) => COOKED.includes(w))) || (has(UNCOOKED) && name.some((w) => EATEN_COOKED.has(w)));
}

/** Whether one letter added, dropped, changed or swapped (two in a long word) makes `a` into `b`. */
function nearly(a: string, b: string): boolean {
  const most = a.length >= 8 ? 2 : 1;
  if (a[0] !== b[0] || Math.abs(a.length - b.length) > most) return false;
  let before: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    [before, last] = [last, row];
  }
  return last[b.length] <= most;
}

/**
 * Foods whose name has every word of the query, in any order. Best first: whole words,
 * a name that starts with a query word, the plain food ("Rice, white") over a dish
 * ("Rice pilaf"), the form usually eaten, plain over
 * made up, common foods (those with a household measure), standard over reduced fat,
 * the words side by side, Australian over American, then the shorter name. A word found nowhere is taken as a
 * typing mistake. An empty query finds nothing.
 */
export function searchFoods<T extends { id?: string; name: string; units?: Record<string, number> | null }>(foods: readonly T[], query: string): T[] {
  const typed = wantedWords(query);
  if (typed.length === 0) return [];
  const named = foods.map((food) => ({ food, name: words(food.name) }));
  const wanted = typed.map((word) => {
    const f = forms(word);
    if (word.length < 4 || named.some(({ name }) => quality(f, name) > 0)) return f;
    return [...new Set(named.flatMap(({ name }) => name))].filter((w) => f.some((form) => nearly(form, w)));
  });
  const phrase = typed.join(" ");
  const without = (list: string[], name: string[]) => !name.some((w) => list.includes(w) && !typed.includes(w));
  const hits: { food: T; rank: number[] }[] = [];
  for (const { food, name } of named) {
    const scores = wanted.map((w) => quality(w, name));
    if (scores.includes(0)) continue;
    const isWanted = (word: string) => wanted.some((w) => w.includes(word));
    // "Nut, almond" is an almond, and "Tofu (soy bean curd)" is tofu.
    const [first, ...others] = food.name.split(",").map((part) => words(part.replace(/\(.*?\)/g, "")));
    const head = first.join() === "nut" && others.length ? others[0] : first;
    hits.push({
      food,
      rank: [
        scores.reduce((a, b) => a + b, 0),
        wanted.some((w) => w.some((form) => head[0]?.startsWith(form))) ? 1 : 0,
        head.length > 0 && head.every(isWanted) ? 1 : 0,
        seldomMeant(name, wanted) ? 0 : 1,
        without(MADE_UP, name) ? 1 : 0,
        food.units ? 1 : 0,
        without(CHANGED, name) ? 1 : 0,
        name.join(" ").includes(phrase) ? 1 : 0,
        food.id?.startsWith("usda:") ? 0 : 1,
        -food.name.length,
      ],
    });
  }
  return hits
    .sort((a, b) => {
      const i = a.rank.findIndex((n, k) => n !== b.rank[k]);
      return i < 0 ? a.food.name.localeCompare(b.food.name) : b.rank[i] - a.rank[i];
    })
    .map((h) => h.food);
}
