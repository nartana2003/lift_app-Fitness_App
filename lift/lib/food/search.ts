/** Lower-case words without accents or punctuation. */
function words(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/[\p{M}'\u2019]/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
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

/**
 * Foods whose name has every word of the query, in any order. Best first: whole
 * words, then a name that starts with a query word, then the shorter name.
 * An empty query finds nothing.
 */
export function searchFoods<T extends { name: string }>(foods: readonly T[], query: string): T[] {
  const wanted = words(query).map(forms);
  if (wanted.length === 0) return [];
  const hits: { food: T; score: number; starts: number }[] = [];
  for (const food of foods) {
    const name = words(food.name);
    const scores = wanted.map((w) => quality(w, name));
    if (scores.includes(0)) continue;
    const starts = wanted.some((w) => w.some((form) => name[0]?.startsWith(form))) ? 1 : 0;
    hits.push({ food, score: scores.reduce((a, b) => a + b, 0), starts });
  }
  return hits
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.starts - a.starts ||
        a.food.name.length - b.food.name.length ||
        a.food.name.localeCompare(b.food.name),
    )
    .map((h) => h.food);
}
