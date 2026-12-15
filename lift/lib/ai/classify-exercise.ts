/**
 * Server-only pure logic for POST /api/ai/classify-exercise.
 *
 * One exercise name goes in (the New exercise form asks only for names the
 * catalogue does not know); its type, primary and secondary muscles and
 * equipment come out. Nothing else is sent: no photo, video link, user data or
 * history.
 *
 * The name is free text, so it is normalised and tag-checked with parse-log's
 * textField (clean first, then check), capped at AI_NAME_MAX characters, must
 * be one line, and reaches the prompt JSON-encoded and escaped inside one
 * <user_data> block that the system prompt declares to be data only.
 *
 * The model's answer is clamped with cleanClassification from
 * lib/exerciseGuess.ts, the same function the client runs again: only the
 * app's muscle groups and equipment, no muscle in both lists, at most
 * AI_MAX_MUSCLES per list, and no primary muscle means no answer.
 */
import type { AiRequest } from "./client";
import { AI_MAX_MUSCLES, AI_NAME_MAX, cleanClassification, type AiClassification } from "../exerciseGuess";
import { EQUIPMENT, MUSCLE_GROUPS } from "../muscles";
import { textField } from "./parse-log";
import { escapeForTag, isObj, onlyKeys, parseJsonText } from "./validate";
import { loadPrompt } from "../../prompts/load";

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

export const MAX_BODY_BYTES = 1_024;
export const MAX_NAME = AI_NAME_MAX;
export const MAX_MUSCLES = AI_MAX_MUSCLES;

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

export type ClassifyExerciseInput = { name: string };

export type ValidateResult = { ok: true; input: ClassifyExerciseInput } | { ok: false; error: string };

/**
 * Strict shape check of the request body (already JSON-parsed): only "name",
 * a one-line string of 1 to MAX_NAME characters after normalising, with
 * nothing that could read as a markup tag.
 */
export function validateInput(raw: unknown): ValidateResult {
  const bad = (error: string): ValidateResult => ({ ok: false, error });
  if (!isObj(raw) || !onlyKeys(raw, ["name"])) return bad("body");
  const name = textField(raw.name, MAX_NAME);
  if (name === null || name.includes("\n")) return bad("name");
  return { ok: true, input: { name } };
}

// ---------------------------------------------------------------------------
// Prompt
// ---------------------------------------------------------------------------

export const SYSTEM_PROMPT = loadPrompt("classify-exercise", {
  muscles: MUSCLE_GROUPS.join(", "),
  equipment: EQUIPMENT.join(", "),
  maxMuscles: MAX_MUSCLES,
});

const nullableEnum = (values: readonly string[]) => ({ anyOf: [{ type: "string", enum: [...values] }, { type: "null" }] });
const muscleList = { type: "array", items: { type: "string", enum: [...MUSCLE_GROUPS] } };

/** JSON schema for structured output. Every value is checked again in parseResponse. */
export const CLASSIFY_SCHEMA = {
  type: "object",
  properties: {
    type: nullableEnum(["Strength", "Cardio"]),
    primary: muscleList,
    secondary: muscleList,
    equipment: nullableEnum(EQUIPMENT),
  },
  required: ["type", "primary", "secondary", "equipment"],
  additionalProperties: false,
} as const;

export function buildPrompt(input: ClassifyExerciseInput): AiRequest {
  const data = escapeForTag(JSON.stringify({ name: input.name }));
  return {
    system: SYSTEM_PROMPT,
    messages: [
      {
        role: "user",
        content: `<user_data>\n${data}\n</user_data>\n\nClassify this exercise.`,
      },
    ],
    output_config: { effort: "low", format: { type: "json_schema", schema: CLASSIFY_SCHEMA as unknown as Record<string, unknown> } },
  };
}

// ---------------------------------------------------------------------------
// Response
// ---------------------------------------------------------------------------

/** The clamped answer (see cleanClassification), or null when the JSON is not an object. */
export function parseResponse(json: unknown): AiClassification | null {
  return cleanClassification(json);
}

/** Parses the model's text, then clamps it. Null on invalid JSON or unusable shape. */
export function parseResponseText(text: string): AiClassification | null {
  const json = parseJsonText(text);
  return json === undefined ? null : parseResponse(json);
}
