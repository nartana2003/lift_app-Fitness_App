// Guess a new exercise's type, muscles and equipment from its name. Everything
// is pure except askAiForGuess, the one network call (POST /api/ai/classify-exercise).
import type { Exercise } from "./exercises";
import { EQUIPMENT, MUSCLE_GROUPS, type Equipment, type MuscleGroup } from "./muscles";

export type ExerciseGuess = {
  category: "strength" | "cardio";
  primary: MuscleGroup[];
  secondary: MuscleGroup[];
  equipment: Equipment;
};

/** Lower case words, punctuation dropped and a plural "s" taken off, in a fixed order. */
const words = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w))
    .sort()
    .join(" ");

/** The catalogue exercise with the same name (any case, word order or plural), or null. */
export function guessFromCatalogue(name: string, catalogue: readonly Exercise[]): ExerciseGuess | null {
  const key = words(name);
  if (!key) return null;
  const hit = catalogue.find((e) => e.muscle_groups.length > 0 && words(e.name) === key);
  if (!hit) return null;
  return {
    category: hit.category === "cardio" ? "cardio" : "strength",
    primary: [...hit.muscle_groups],
    secondary: hit.secondary_groups.filter((m) => !hit.muscle_groups.includes(m)),
    equipment: hit.equipment,
  };
}

type Rule = [RegExp, ExerciseGuess["category"], MuscleGroup[], MuscleGroup[], Equipment];

// First match wins, so the narrower patterns come first (leg curl and wrist curl
// before curl, rear delt fly before fly, calf raise before leg press). The
// movement decides, not the bench or the grip: presses, dips, pull-ups and rows
// come before "bench" (bench dips, incline bench row), and neck before curl.
// "Grip" is a modifier, never forearms on its own. Strength movements come before the
// cardio words, so "running lunges", "plank walk" and "bike crunch" stay strength.
// "incline" and "decline" are modifiers: only "incline ... press" is the chest.
const RULES: Rule[] = [
  [/\b(rower|rowing machine|indoor rowing|row erg|erg)\b/, "cardio", ["Back", "Quads"], ["Hamstrings", "Biceps"], "Machine/Cable"],
  [/\bnordic walk/, "cardio", ["Quads"], ["Calves", "Glutes", "Shoulders"], "Other"],
  [/\bfarmer/, "strength", ["Forearms", "Traps"], ["Abs/Core"], "Dumbbell"],
  [/\b(hip thrust|glute bridge|glute kickback|donkey kick)/, "strength", ["Glutes"], ["Hamstrings"], "Barbell"],
  [/\b(back extension|hyperextension|good morning)/, "strength", ["Lower back"], ["Glutes", "Hamstrings"], "Bodyweight"],
  [/\b(leg curl|hamstring curl|nordic|rdl|romanian)/, "strength", ["Hamstrings"], ["Glutes"], "Machine/Cable"],
  [/\bdeadlift/, "strength", ["Hamstrings", "Glutes"], ["Lower back", "Traps", "Forearms"], "Barbell"],
  [/\bleg extension/, "strength", ["Quads"], [], "Machine/Cable"],
  [/\b(calf|calves)\b/, "strength", ["Calves"], [], "Machine/Cable"],
  [/\bwall sits?\b/, "strength", ["Quads"], ["Glutes"], "Bodyweight"],
  [/\b(squat|leg press|lunge|lunges|step ?ups?)\b/, "strength", ["Quads"], ["Glutes", "Hamstrings"], "Machine/Cable"],
  [/\b(band walks?|banded walks?|monster walks?|lateral walks?)\b/, "strength", ["Hips/Adductors/Abductors", "Glutes"], [], "Bands"],
  [/\bcrab walks?\b/, "strength", ["Triceps", "Glutes"], ["Shoulders", "Abs/Core"], "Bodyweight"],
  [/\b(abduct|adduct)/, "strength", ["Hips/Adductors/Abductors"], ["Glutes"], "Machine/Cable"],
  [/\b(wrist|forearm|forearms)\b/, "strength", ["Forearms"], [], "Dumbbell"],
  [/\b(lateral raise|front raise|rear delt|reverse fl(y|ys|ye|yes|ies)|reverse pec deck|face pull)/, "strength", ["Shoulders"], ["Traps"], "Dumbbell"],
  [/\bupright rows?\b/, "strength", ["Shoulders", "Traps"], ["Biceps"], "Machine/Cable"],
  [/\b(shoulder press|overhead press|military press|arnold|landmine press|neck press|pike push ?ups?|handstand push ?ups?)/, "strength", ["Shoulders"], ["Triceps"], "Dumbbell"],
  [/\bclose grip bench/, "strength", ["Triceps"], ["Chest", "Shoulders"], "Barbell"],
  [/\b(tricep|triceps|pushdown|skull ?crushers?|dips?|kickback|overhead extension)\b/, "strength", ["Triceps"], [], "Machine/Cable"],
  [/\b(pull ?ups?|chin ?ups?|pulldown|pull ?down)\b/, "strength", ["Lats"], ["Biceps", "Back"], "Machine/Cable"],
  [/\brows?\b/, "strength", ["Back", "Lats"], ["Biceps"], "Machine/Cable"],
  [/\b(fly|flys|flye|flyes|flies|pec deck)\b/, "strength", ["Chest"], ["Shoulders"], "Machine/Cable"],
  [/\b(bench|chest press|push ?ups?|press ?ups?)\b|\b(incline|decline)\b.*\bpress\b/, "strength", ["Chest"], ["Shoulders", "Triceps"], "Barbell"],
  [/\b(pallof press|dead bugs?|mountain climbers?)\b/, "strength", ["Abs/Core"], [], "Bodyweight"],
  [/\bshrugs?\b/, "strength", ["Traps"], ["Forearms"], "Dumbbell"],
  [/\bneck\b/, "strength", ["Neck"], [], "Other"],
  [/\bcurls?\b/, "strength", ["Biceps"], ["Forearms"], "Dumbbell"],
  [/\b(crunch|crunches|plank|sit ?ups?|(leg|knee) raises?|ab wheel|rollout|russian twist|wood ?chop|abs|core)\b/, "strength", ["Abs/Core"], [], "Bodyweight"],
  [/\b(treadmill|run|running|jog|jogging|sprint|sprints)\b/, "cardio", ["Quads", "Hamstrings"], ["Calves", "Glutes"], "Bodyweight"],
  [/\b(bike|cycling|cycle|spin|spinning)\b/, "cardio", ["Quads"], ["Hamstrings", "Calves"], "Machine/Cable"],
  [/\b(elliptical|cross ?trainer)\b/, "cardio", ["Quads"], ["Glutes", "Hamstrings"], "Machine/Cable"],
  [/\b(stair|stairs|stairmaster|stepper|step mill)\b/, "cardio", ["Quads", "Glutes"], ["Calves"], "Machine/Cable"],
  [/\b(jump rope|skipping|rope jump|rope jumping)\b/, "cardio", ["Calves"], ["Quads", "Shoulders"], "Other"],
  [/\b(walk|walking|hike|hiking)\b/, "cardio", ["Quads"], ["Calves", "Glutes"], "Bodyweight"],
  [/\b(swim|swimming)\b/, "cardio", ["Back", "Shoulders"], ["Lats"], "Other"],
];

// Equipment named in the exercise wins over the rule's usual one.
const EQUIPMENT_WORDS: [RegExp, Equipment][] = [
  [/\b(dumbbell|dumbbells|db)\b/, "Dumbbell"],
  [/\b(barbell|bb|ez bar|trap bar|landmine)\b/, "Barbell"],
  [/\b(kettlebell|kettlebells|kb)\b/, "Kettlebell"],
  [/\b(band|bands|banded)\b/, "Bands"],
  [/\b(cable|cables|machine|lever|smith|treadmill)\b/, "Machine/Cable"],
  [/\b(bodyweight|body weight|push ?ups?|press ?ups?|pull ?ups?|chin ?ups?|dips?)\b/, "Bodyweight"],
];

const ruleText = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, " ");

/** The equipment the name states ("dumbbell", "cable"), or null. */
export function equipmentFromName(name: string): Equipment | null {
  const s = ruleText(name);
  return EQUIPMENT_WORDS.find(([re]) => re.test(s))?.[1] ?? null;
}

/** A guess from keywords in the name ("cable curl", "rowing machine"), or null when none is known. */
export function guessFromRules(name: string): ExerciseGuess | null {
  const s = ruleText(name);
  const rule = RULES.find(([re]) => re.test(s));
  if (!rule) return null;
  const [, category, primary, secondary, equipment] = rule;
  return {
    category,
    primary: [...primary],
    secondary: [...secondary],
    equipment: equipmentFromName(name) ?? equipment,
  };
}

/**
 * The New exercise form's auto-fill without the network: the built-in
 * catalogue first, then the keyword rules; null when neither knows the name.
 * guessExerciseWithAi puts the AI between the two.
 */
export function guessExercise(name: string, catalogue: readonly Exercise[]): ExerciseGuess | null {
  return guessFromCatalogue(name, catalogue) ?? guessFromRules(name);
}

// ---------------------------------------------------------------------------
// AI step (POST /api/ai/classify-exercise). The server cleans the model's
// answer with cleanClassification and the client cleans the route's answer
// again with the same function. Any failure means "no answer", and the
// keyword rules decide instead.
// ---------------------------------------------------------------------------

export const CLASSIFY_ROUTE = "/api/ai/classify-exercise";
/** Longest name sent to the AI (the route rejects longer ones). */
export const AI_NAME_MAX = 80;
/** Most primary and most secondary muscles kept from an AI answer. */
export const AI_MAX_MUSCLES = 3;
/** How long the form waits for the AI before using the rules. */
export const AI_TIMEOUT_MS = 8_000;

export type AiClassification = {
  type: "Strength" | "Cardio" | null;
  primary: MuscleGroup[];
  secondary: MuscleGroup[];
  equipment: Equipment | null;
};

/** The answer for a name the AI does not recognise. */
export const NO_CLASSIFICATION: AiClassification = { type: null, primary: [], secondary: [], equipment: null };

const muscles = (v: unknown, skip: readonly MuscleGroup[]): MuscleGroup[] => {
  const out: MuscleGroup[] = [];
  if (!Array.isArray(v)) return out;
  for (const m of v as unknown[]) {
    if (out.length >= AI_MAX_MUSCLES) break;
    if (typeof m !== "string" || !(MUSCLE_GROUPS as readonly string[]).includes(m)) continue;
    const g = m as MuscleGroup;
    if (!out.includes(g) && !skip.includes(g)) out.push(g);
  }
  return out;
};

/**
 * Clamps an AI answer to the app's values: unknown types, muscles and
 * equipment are dropped, a muscle in primary is taken out of secondary, each
 * list keeps at most AI_MAX_MUSCLES. With no valid primary muscle left it is
 * NO_CLASSIFICATION. Null when the value is not an object at all.
 */
export function cleanClassification(json: unknown): AiClassification | null {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const o = json as Record<string, unknown>;
  const primary = muscles(o.primary, []);
  if (primary.length === 0) return { type: null, primary: [], secondary: [], equipment: null };
  return {
    type: o.type === "Strength" || o.type === "Cardio" ? o.type : null,
    primary,
    secondary: muscles(o.secondary, primary),
    equipment: typeof o.equipment === "string" && (EQUIPMENT as readonly string[]).includes(o.equipment) ? (o.equipment as Equipment) : null,
  };
}

/**
 * A guess that may leave the type or the equipment out; the form then keeps
 * the value it already shows.
 */
export type PartialGuess = Pick<ExerciseGuess, "primary" | "secondary"> & Partial<Pick<ExerciseGuess, "category" | "equipment">>;

/**
 * The form's guess from a route answer, or null when it holds nothing usable.
 * A missing type is left out; missing equipment comes from the name
 * ("dumbbell ..."), else is left out.
 */
export function guessFromAi(json: unknown, name: string): PartialGuess | null {
  const c = cleanClassification(json);
  if (!c || c.primary.length === 0) return null;
  const guess: PartialGuess = { primary: c.primary, secondary: c.secondary };
  if (c.type) guess.category = c.type === "Cardio" ? "cardio" : "strength";
  const equipment = c.equipment ?? equipmentFromName(name);
  if (equipment) guess.equipment = equipment;
  return guess;
}

/** Answers per name for this page session (a pending request is shared). */
const aiCache = new Map<string, Promise<PartialGuess | null>>();
/** Set once the route says the server has no AI key; no more requests this page session. */
let aiOff = false;

/** Clears the AI answers and the unavailable flag (tests). */
export function resetExerciseAi() {
  aiCache.clear();
  aiOff = false;
}

/** Statuses that may change soon (signed out, rate limited, busy): never kept for the session. */
const RETRY_LATER = [401, 429, 503];

/**
 * Asks the AI about one name; only the name is sent. Null when offline, when
 * the AI is unavailable, refuses, fails, is too slow or does not know the
 * name. An answer is kept for the session, except a network error, a timeout,
 * 401, 429 or 503, so a later blur may try again. Only a 503 whose body says
 * {unavailable: true} (the server has no key) stops all further requests.
 */
export function askAiForGuess(name: string): Promise<PartialGuess | null> {
  const n = name.trim();
  if (!n || n.length > AI_NAME_MAX || aiOff) return Promise.resolve(null);
  if (typeof navigator !== "undefined" && navigator.onLine === false) return Promise.resolve(null);
  const key = n.toLowerCase();
  const cached = aiCache.get(key);
  if (cached) return cached;
  const ask = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), AI_TIMEOUT_MS);
    try {
      const res = await fetch(CLASSIFY_ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: n }),
        signal: ctrl.signal,
      });
      if (res.ok) return guessFromAi(await res.json(), n);
      if (res.status === 503) {
        const body = (await res.json().catch(() => null)) as { unavailable?: unknown } | null;
        if (body?.unavailable === true) aiOff = true;
      }
      if (RETRY_LATER.includes(res.status)) aiCache.delete(key);
      return null;
    } catch {
      aiCache.delete(key);
      return null;
    } finally {
      clearTimeout(timer);
    }
  })();
  aiCache.set(key, ask);
  return ask;
}

/**
 * The New exercise form's auto-fill: the catalogue first, then the AI (only
 * for names the catalogue does not know), then the keyword rules. When the AI
 * and the rules disagree on Strength versus Cardio, the rules win (they were
 * tuned against wrong guesses). A type or equipment the AI leaves out comes
 * from the rules when they know the name, else is left out. Never rejects;
 * with no AI it gives the same answer as guessExercise.
 */
export async function guessExerciseWithAi(
  name: string,
  catalogue: readonly Exercise[],
  askAi: (name: string) => Promise<PartialGuess | null> = askAiForGuess,
): Promise<PartialGuess | null> {
  const known = guessFromCatalogue(name, catalogue);
  if (known) return known;
  const rules = guessFromRules(name);
  const ai = await askAi(name).catch(() => null);
  if (!ai) return rules;
  if (!rules) return ai;
  if (ai.category && ai.category !== rules.category) return rules;
  return { ...ai, category: ai.category ?? rules.category, equipment: ai.equipment ?? rules.equipment };
}
