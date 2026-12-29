/**
 * Server-only pure logic for POST /api/ai/log-food.
 *
 * A photo of a meal, a sentence ("dal and rice, one bowl"), or a correction to the
 * meal being checked goes in; foods with grams and a food database id come out. The
 * model never supplies a nutrient value and the result has no field for one: the app
 * looks the id up in public/foods.json and does the maths.
 *
 * Safety, as in parse-log.ts and photo-analysis.ts: free text is normalised, capped
 * and refused when tag-like, and reaches the prompt only escaped inside one
 * <user_data> block; a photo is checked and its metadata stripped; a food number the
 * model returns must be one from the list it was given.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { AiRequest } from "./client";
import type { Food, FoodFile } from "../food/types";
import { loadPrompt } from "../../prompts/load";
import { textField } from "./parse-log";
import { base64Len, cleanImage, cleanText, encodeBase64, isMediaType, MAX_IMAGE_BYTES, type PhotoMediaType } from "./photo-analysis";
import { escapeForTag, isInt, isNum, isObj, onlyKeys, parseJsonText } from "./validate";

/** Food logging runs on a newer model than the rest of the app (lib/ai/client.ts). */
export const FOOD_MODEL = "claude-sonnet-5-6";
export const MAX_TEXT = 1_000;
/** Foods in an answer, ingredients in a meal being corrected, and own foods offered. */
export const MAX_ITEMS = 40;
export const MAX_NAME = 80;
/** Longest ingredient or own food name accepted, as in the food log. */
export const MAX_CURRENT_NAME = 200;
/** The most of one food an answer may hold. */
export const MAX_GRAMS = 5_000;
const MAX_CURRENT_GRAMS = 100_000;
export const MAX_BODY_BYTES = base64Len(MAX_IMAGE_BYTES) + 16_384;

const FOODS: readonly Food[] = (JSON.parse(readFileSync(path.join(process.cwd(), "public", "foods.json"), "utf8")) as FoodFile).foods;

const measures = (f: Food) =>
  f.units
    ? ` (${Object.entries(f.units)
        .map(([unit, grams]) => `1 ${unit} = ${grams} g`)
        .join(", ")})`
    : "";

type Named = { name: string; grams: number };

export type LogFoodInput =
  | { photo: { media_type: PhotoMediaType; data: string } }
  /** `current` is the meal being corrected; `own` the user's own foods the words may mean, with the grams in a serve. */
  | { text: string; current?: Named[]; own?: Named[] };

export type ValidateResult = { ok: true; input: LogFoodInput } | { ok: false };

/** Named foods, or null when any of them is unusable. */
function namedList(raw: unknown): Named[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_ITEMS) return null;
  const out: Named[] = [];
  for (const c of raw as unknown[]) {
    if (!isObj(c) || !onlyKeys(c, ["name", "grams"]) || !isNum(c.grams, 0, MAX_CURRENT_GRAMS)) return null;
    const name = textField(c.name, MAX_CURRENT_NAME);
    if (!name) return null;
    out.push({ name, grams: c.grams });
  }
  return out;
}

/** Strict shape check: { photo: { media_type, data } }, or { text, current?, own? }. */
export function validateInput(raw: unknown): ValidateResult {
  const bad: ValidateResult = { ok: false };
  if (!isObj(raw)) return bad;
  if (raw.photo !== undefined) {
    const p = raw.photo;
    if (!onlyKeys(raw, ["photo"]) || !isObj(p) || !onlyKeys(p, ["media_type", "data"]) || !isMediaType(p.media_type)) return bad;
    const img = cleanImage(p.media_type, p.data);
    return img ? { ok: true, input: { photo: { media_type: p.media_type, data: encodeBase64(img.bytes) } } } : bad;
  }
  if (!onlyKeys(raw, ["text", "current", "own"])) return bad;
  const text = textField(raw.text, MAX_TEXT);
  if (!text) return bad;
  const input: LogFoodInput = { text };
  for (const key of ["current", "own"] as const) {
    if (raw[key] === undefined) continue;
    const list = namedList(raw[key]);
    if (!list) return bad;
    input[key] = list;
  }
  return { ok: true, input };
}

export const SYSTEM_PROMPT = loadPrompt("log-food", { foods: FOODS.map((f, i) => `${i} ${f.name}${measures(f)}`).join("\n"), maxItems: MAX_ITEMS });

export const LOG_FOOD_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          food: { anyOf: [{ type: "integer" }, { type: "null" }] },
          item: { anyOf: [{ type: "integer" }, { type: "null" }] },
          own: { anyOf: [{ type: "integer" }, { type: "null" }] },
          grams: { type: "number" },
          rough: { type: "boolean" },
        },
        required: ["name", "food", "item", "own", "grams", "rough"],
        additionalProperties: false,
      },
    },
  },
  required: ["items"],
  additionalProperties: false,
} as const;

/** Grams as shown to the model: whole, with small amounts kept (a pinch of salt is not 0 g). */
const shownGrams = (grams: number) => (grams >= 10 ? Math.round(grams) : Number(grams.toPrecision(2)));

export function buildPrompt(input: LogFoodInput): AiRequest {
  const task = "photo" in input ? "List the foods in this photo." : input.current ? "Correct the meal." : "List the foods in the text.";
  return {
    model: FOOD_MODEL,
    // The food list is long and never changes, so it is cached between calls.
    system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    messages: [
      {
        role: "user",
        content: [
          "photo" in input
            ? { type: "image", source: { type: "base64", media_type: input.photo.media_type, data: input.photo.data } }
            : {
                type: "text",
                text: `<user_data>\n${escapeForTag(
                  JSON.stringify({
                    text: input.text,
                    current: input.current?.map((c, item) => ({ item, name: c.name, grams: shownGrams(c.grams) })),
                    own: input.own?.map((c, own) => ({ own, name: c.name, serve_grams: shownGrams(c.grams) })),
                  }),
                )}\n</user_data>`,
              },
          { type: "text", text: task },
        ],
      },
    ],
    // Portions read off a photo are the hard part, so a photo gets more thought.
    output_config: { effort: "photo" in input ? "medium" : "low", format: { type: "json_schema", schema: LOG_FOOD_SCHEMA as unknown as Record<string, unknown> } },
  };
}

export type LoggedFood = {
  name: string;
  /** Id in the food database; null when nothing matched or the food is `item` or `own`. */
  food_id: string | null;
  /** Position in `current` of an ingredient that stays. */
  item: number | null;
  /** Position in `own` of a food of the user's. */
  own: number | null;
  grams: number;
  rough: boolean;
};
export type LogFoodResult = { items: LoggedFood[] };

/**
 * Checks the model's JSON. Null when the shape is unusable, too many foods included:
 * leaving some out would quietly change the meal. A food number that is not in the
 * list, or an amount that is not usable, makes the food unmatched, which the app shows.
 */
export function parseResponse(json: unknown, input: LogFoodInput): LogFoodResult | null {
  if (!isObj(json) || !Array.isArray(json.items) || json.items.length > MAX_ITEMS) return null;
  const current = "photo" in input ? [] : (input.current ?? []);
  const mine = "photo" in input ? [] : (input.own ?? []);
  const used = new Set<number>();
  const items: LoggedFood[] = [];
  for (const raw of json.items as unknown[]) {
    if (!isObj(raw)) return null;
    const usable = isNum(raw.grams, 0, Infinity) && raw.grams > 0;
    // An ingredient that was already 0 g may stay so.
    const stays = isInt(raw.item, 0, current.length - 1) && !used.has(raw.item) && (usable || (raw.grams === 0 && current[raw.item].grams === 0));
    const item = stays ? (raw.item as number) : null;
    if (item !== null) used.add(item);
    const own = usable && item === null && isInt(raw.own, 0, mine.length - 1) ? raw.own : null;
    const food = usable && item === null && own === null && isInt(raw.food, 0, FOODS.length - 1) ? FOODS[raw.food] : null;
    const name = cleanText(raw.name, MAX_NAME) ?? food?.name ?? (item !== null ? current[item].name : own !== null ? mine[own].name : null);
    if (!name) return null;
    items.push({
      name,
      food_id: food?.id ?? null,
      item,
      own,
      grams: usable ? Math.min(raw.grams as number, item === null ? MAX_GRAMS : MAX_CURRENT_GRAMS) : 0,
      // An amount read off a photo is always a guess.
      rough: "photo" in input || raw.rough !== false,
    });
  }
  return { items };
}

export function parseResponseText(text: string, input: LogFoodInput): LogFoodResult | null {
  const json = parseJsonText(text);
  return json === undefined ? null : parseResponse(json, input);
}
