// Reading cardio (time and distance) out of a typed or dictated workout line.
// Pure and client-safe: used by the rules of the parse-log route and by Quick
// log itself when there is no AI key.
import { CARDIO_IDS, cardioIds, MAX_DISTANCE_KM, MAX_DURATION_SEC, parseDuration } from "./cardio";
import { tokens } from "./lyfta/match";

export const KM_PER_MILE = 1.609344;
/** Most sets one cardio phrase can give (MAX_SETS in lib/ai/parse-log.ts). */
export const MAX_COUNT = 20;

const BIKES = ["Recumbent_Bike", "Bicycling_Stationary", "Bicycling"];
const STATIONARY = ["Bicycling_Stationary", "Recumbent_Bike", "Bicycling"];
const CYCLING = ["Bicycling", "Bicycling_Stationary", "Recumbent_Bike"];
const RUNS = ["Running_Treadmill", "Trail_Running_Walking", "Jogging_Treadmill"];
const JOGS = ["Jogging_Treadmill", "Running_Treadmill", "Trail_Running_Walking"];
const WALKS = ["Walking_Treadmill", "Trail_Running_Walking"];
const ROWER = ["Rowing_Stationary"];
const STAIRS = ["Stairmaster", "Step_Mill"];
const ROPE = ["Rope_Jumping"];

/** Everyday words for the catalogue's cardio exercises, best match first. "row" is handled by isRowing. */
export const CARDIO_SHORTHAND: Record<string, readonly string[]> = {
  bike: BIKES,
  biking: BIKES,
  biked: BIKES,
  "recumbent bike": BIKES,
  "exercise bike": STATIONARY,
  "stationary bike": STATIONARY,
  spin: STATIONARY,
  "spin bike": STATIONARY,
  spinning: STATIONARY,
  cycle: CYCLING,
  cycled: CYCLING,
  cycling: CYCLING,
  bicycle: CYCLING,
  bicycling: CYCLING,
  run: RUNS,
  ran: RUNS,
  running: RUNS,
  treadmill: RUNS,
  "treadmill run": RUNS,
  jog: JOGS,
  jogged: JOGS,
  jogging: JOGS,
  walk: WALKS,
  walked: WALKS,
  walking: WALKS,
  "treadmill walk": WALKS,
  rowing: ROWER,
  rower: ROWER,
  "rowing machine": ROWER,
  elliptical: ["Elliptical_Trainer"],
  "cross trainer": ["Elliptical_Trainer"],
  stairs: STAIRS,
  "stair climber": STAIRS,
  stairmaster: STAIRS,
  "stair master": STAIRS,
  "step mill": ["Step_Mill", "Stairmaster"],
  skipping: ROPE,
  skipped: ROPE,
  "jump rope": ROPE,
  "skipping rope": ROPE,
  skating: ["Skating"],
  skated: ["Skating"],
};

const key = (name: string) => tokens(name).join(" ");
const BY_KEY = new Map(Object.entries(CARDIO_SHORTHAND).map(([k, ids]) => [key(k), ids]));

export const cardioShorthand = (name: string): readonly string[] | undefined => BY_KEY.get(key(name));

/** Split text into exercise phrases: new lines, ";", and ",", "and", "then", "." before a word. */
export function splitSegments(text: string): string[] {
  return text
    .split(/\n|;|\s*,\s*(?=[a-z])|\s+(?:and|then)\s+(?=[a-z])|\.\s+(?=[a-z])/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Whole seconds in 1..MAX_DURATION_SEC, or null when unusable. */
export function clampDurationSec(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const s = Math.round(v);
  return s >= 1 ? Math.min(s, MAX_DURATION_SEC) : null;
}

/** Km to 2 decimals, above 0 and at most MAX_DISTANCE_KM, or null when unusable. */
export function clampDistanceKm(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const km = Math.round(v * 100) / 100;
  return km > 0 ? Math.min(km, MAX_DISTANCE_KM) : null;
}

export type CardioValues = {
  /** How many sets ("3x5 min" is 3). */
  count: number;
  duration_sec: number | null;
  distance_km: number | null;
};

export type CardioPhrase = CardioValues & {
  /** The phrase with times, distances, numbers and filler words removed (may be empty). */
  name: string;
  /** True when numbers were left over that are neither a time nor a distance ("3x10"). */
  numbers: boolean;
};

const NUM = String.raw`(\d+(?:\.\d+)?|\.\d+)`;
const TIME_OR_DISTANCE = String.raw`(?:hours?|hrs?|h|minutes?|mins?|seconds?|secs?|s|kms?|kilomet(?:er|re)s?|k|miles?|mi|met(?:er|re)s?|m)(?![a-z])`;

const TIME_WORD = String.raw`(?:hours?|hrs?|minutes?|mins?|seconds?|secs?)(?![a-z])`;
/** A rest length: "1:00", "90 seconds". */
const REST_TIME = String.raw`(?:\d+:\d{2}|\d+(?:\.\d+)?\s*(?:minutes?|mins?|seconds?|secs?|s)(?![a-z]))`;

/** Looks like a time or a distance but is not one: clock times, pace, speed, machine settings, calories, rest. */
const NOT_LOGGED = [
  /\b\d{1,2}(?::\d{2})?\s*[ap]\.?m\b\.?/g,
  /\d+(?::\d{2}|\.\d+)?\s*(?:min(?:ute)?s?)?\s*(?:\/|\bper\b|\ba\b)\s*(?:km|kilomet(?:er|re)|mile|mi)(?![a-z])/g,
  /\d+(?:\.\d+)?\s*(?:km\/h|kmh|kph|mph|(?:kms?|kilomet(?:er|re)s?|miles?)\s+(?:per|an)\s+hour)/g,
  // "incline 30 min" is half an hour on an incline: only the word goes. "incline 5" is a setting.
  new RegExp(String.raw`\b(?:level|resistance|incline|speed)\b(?=\s*\d+(?:\.\d+)?\s*-?\s*${TIME_WORD})`, "g"),
  new RegExp(String.raw`\b(?:level|resistance|incline|speed)\s*\d+(?:\.\d+)?(?![\d.])(?!\s*-?\s*${TIME_WORD})\s*%?`, "g"),
  /\d+(?:\.\d+)?\s*(?:%|percent)/g,
  /\d+(?:\.\d+)?\s*(?:k?cals?|calories)(?![a-z])/g,
  // "1:00 rest", "90s rest", unless the time after "rest" is the rest: "20 min rest 1 min".
  new RegExp(String.raw`${REST_TIME}\s*(?:of\s+)?rest\b(?!\s*(?:of|for|:)?\s*${REST_TIME})`, "g"),
  new RegExp(String.raw`\brest\s*(?:of|for|:)?\s*${REST_TIME}`, "g"),
];

const FILLER =
  /\b(?:sets?|reps?|of|at|with|x|for|in|on|the|a|an|and|then|did|do|done|i|my|went|go|distance|time|duration|today|ride|session|cardio|machine|minutes?|mins?|hours?|seconds?|m|kgs?|lbs?|about|around|some|rest|between)\b/g;

/** One phrase: "bike 20 minutes 6 km", "ran 5k in 25:00", "rower 3x500 m". */
export function parseCardioPhrase(seg: string): CardioPhrase {
  let s = ` ${seg.toLowerCase()} `
    .replace(/(\d),(?=\d{3}(?!\d))/g, "$1")
    // "5,5 km": a decimal comma.
    .replace(/(\d),(\d{1,2})(?=\s*(?:kms?|kilomet(?:er|re)s?|k|miles?|mi)(?![a-z]))/g, "$1.$2");
  for (const re of NOT_LOGGED) s = s.replace(re, " ");
  let count = 1;
  let sec = 0;
  let km = 0;
  const cut = (pattern: string, fn: (...m: string[]) => void) => {
    s = s.replace(new RegExp(pattern, "g"), (...m: string[]) => {
      fn(...m);
      return " ";
    });
  };
  // "3x5 min", "4 x 500 m": that many sets.
  cut(String.raw`(\d+)\s*[x×*]\s*(?=${NUM}\s*-?\s*${TIME_OR_DISTANCE})`, (_, n) => {
    count = Math.max(1, Math.min(Number(n), MAX_COUNT));
  });
  // Clock times first, with any unit after them: "25:30 mins" is 25:30, "1:30 hours" and "1:30h" are 1 h 30.
  cut(String.raw`(?<![\d:])(\d{1,3}(?::\d{1,2}){1,2})(?![\d:])(?:\s*(?:(hours?|hrs?|h)|minutes?|mins?|seconds?|secs?)(?![a-z]))?`, (_, clock, hours) => {
    const hoursMinutes = hours && clock.split(":").length === 2;
    sec += parseDuration(hoursMinutes ? `${clock}:00` : clock) ?? 0;
  });
  cut(String.raw`\bhalf an hour\b`, () => (sec += 1800));
  cut(String.raw`\ban hour and a half\b`, () => (sec += 5400));
  cut(String.raw`\ban hour\b`, () => (sec += 3600));
  // "1 hour", "1h30", "1h 30m", "1 hour 30". A number after the hours is minutes unless it has its own unit.
  cut(String.raw`${NUM}\s*-?\s*(?:hours?|hrs?|h)(?![a-z])(?:\s*(?:and\s+)?(\d{1,2})(?:\s*m(?![a-z])|(?![\d.:])(?!\s*(?:${TIME_OR_DISTANCE}|[x×*%]))))?`, (_, h, m) => {
    sec += Number(h) * 3600 + Number(m || 0) * 60;
  });
  cut(String.raw`${NUM}\s*-?\s*(?:minutes?|mins?)(?![a-z])`, (_, n) => (sec += Number(n) * 60));
  cut(String.raw`${NUM}\s*-?\s*(?:seconds?|secs?|s)(?![a-z])`, (_, n) => (sec += Number(n)));
  cut(String.raw`${NUM}\s*-?\s*(?:kms?|kilomet(?:er|re)s?|k)(?![a-z])`, (_, n) => (km += Number(n)));
  cut(String.raw`${NUM}\s*-?\s*(?:miles?|mi)(?![a-z])`, (_, n) => (km += Number(n) * KM_PER_MILE));
  cut(String.raw`${NUM}\s*-?\s*met(?:er|re)s?(?![a-z])`, (_, n) => (km += Number(n) / 1000));
  // A bare "m" is metres only for 100 or more ("2000m").
  cut(String.raw`(\d{3,})\s*m(?![a-z])`, (_, n) => (km += Number(n) / 1000));

  const numbers = /\d/.test(s);
  const name = s
    .replace(/\d+(?:\.\d+)?/g, " ")
    .replace(FILLER, " ")
    .replace(/[@×*:=+\-–—,./()%!?]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { name, numbers, count, duration_sec: clampDurationSec(sec), distance_km: clampDistanceKm(km) };
}

export const isTimed = (c: CardioValues): boolean => c.duration_sec !== null || c.distance_km !== null;

/**
 * "row" alone is the barbell row. It means the rowing machine when a distance
 * is given, or a time with no other numbers.
 */
const isRowing = (c: CardioPhrase): boolean =>
  /^(?:row|rows|rowed)$/.test(c.name) && (c.distance_km !== null || (c.duration_sec !== null && !c.numbers));

/** The name to match a phrase's exercise by. */
export const cardioName = (c: CardioPhrase): string => (isRowing(c) ? "rowing" : c.name);

/** A time or distance given apart from its exercise ("bike, distance 6 km") added to it. */
export function addCardio(a: CardioValues, b: CardioValues): CardioValues {
  return {
    count: a.count,
    duration_sec: clampDurationSec((a.duration_sec ?? 0) + (b.duration_sec ?? 0)),
    distance_km: clampDistanceKm((a.distance_km ?? 0) + (b.distance_km ?? 0)),
  };
}

export type CardioLogSet = { reps: 0; weight_kg: null; duration_sec: number | null; distance_km: number | null };

/** The sets of one cardio phrase. With no time and no distance: one empty set, so the time can be asked for. */
export function cardioSets(c: CardioValues): CardioLogSet[] {
  const set: CardioLogSet = { reps: 0, weight_kg: null, duration_sec: c.duration_sec, distance_km: c.distance_km };
  return Array.from({ length: isTimed(c) ? c.count : 1 }, () => ({ ...set }));
}

export type CardioLogItem = {
  name: string;
  exercise_id: string;
  confidence: "high";
  alternates: string[];
  sets: CardioLogSet[];
};

/**
 * A whole log read without the model, only when every exercise in it is cardio:
 * any other words or numbers ("bench three sets") would be silently lost.
 * Null otherwise (strength logs need the model). `nameOf` gives the catalogue
 * name of an id, or undefined when the app does not know it.
 */
export function parseCardioLog(text: string, nameOf: (id: string) => string | undefined): CardioLogItem[] | null {
  const idsFor = (name: string): string[] => {
    const k = key(name);
    // The user's own cardio first (on the device only), its name read like the
    // typed one, so "Ski Machine", "Cardio Boxing" and "Zone 2 Bike" match.
    const own = cardioIds().filter((id) => id.startsWith("custom-") && key(parseCardioPhrase(nameOf(id) ?? "").name) === k);
    if (own.length) return own;
    const short = cardioShorthand(name);
    if (short) return short.filter((id) => nameOf(id) !== undefined);
    return CARDIO_IDS.filter((id) => key(nameOf(id) ?? "") === k);
  };
  const found: { name: string; ids: string[]; values: CardioValues }[] = [];
  for (const raw of splitSegments(text)) {
    const c = parseCardioPhrase(raw);
    const prev = found[found.length - 1];
    if (!c.name && isTimed(c) && prev) {
      prev.values = addCardio(prev.values, c);
      continue;
    }
    const name = cardioName(c);
    const ids = name ? idsFor(name) : [];
    if (ids.length) found.push({ name, ids, values: c });
    // Anything else that is named or has numbers may be a strength log: not ours to read.
    else if (name || /\d/.test(raw)) return null;
  }
  if (!found.length) return null;
  return found.map(({ name, ids: [id, ...alternates], values }) => ({
    name,
    exercise_id: id,
    confidence: "high",
    alternates,
    sets: cardioSets(values),
  }));
}
