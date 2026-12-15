// Guess a new exercise's type, muscles and equipment from its name (pure, no I/O).
import type { Exercise } from "./exercises";
import type { Equipment, MuscleGroup } from "./muscles";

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

/** A guess from keywords in the name ("cable curl", "rowing machine"), or null when none is known. */
export function guessFromRules(name: string): ExerciseGuess | null {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, " ");
  const rule = RULES.find(([re]) => re.test(s));
  if (!rule) return null;
  const [, category, primary, secondary, equipment] = rule;
  return {
    category,
    primary: [...primary],
    secondary: [...secondary],
    equipment: EQUIPMENT_WORDS.find(([re]) => re.test(s))?.[1] ?? equipment,
  };
}

/**
 * The New exercise form's auto-fill: the built-in catalogue first, then the
 * keyword rules; null when neither knows the name. A later AI step goes
 * between the two.
 */
export function guessExercise(name: string, catalogue: readonly Exercise[]): ExerciseGuess | null {
  return guessFromCatalogue(name, catalogue) ?? guessFromRules(name);
}
