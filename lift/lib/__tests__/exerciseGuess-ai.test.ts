import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AI_MAX_MUSCLES,
  AI_NAME_MAX,
  AI_TIMEOUT_MS,
  CLASSIFY_ROUTE,
  NO_CLASSIFICATION,
  askAiForGuess,
  cleanClassification,
  equipmentFromName,
  guessExercise,
  guessExerciseWithAi,
  guessFromAi,
  guessFromRules,
  resetExerciseAi,
} from "../exerciseGuess";
import type { Exercise } from "../exercises";

const ex = (over: Partial<Exercise>): Exercise => ({
  id: "X",
  name: "X",
  muscle_groups: [],
  secondary_groups: [],
  equipment: "Barbell",
  category: "strength",
  mechanic: null,
  force: null,
  level: "beginner",
  instructions: [],
  image_urls: [],
  tiktok_url: "",
  ...over,
});

const CATALOGUE = [ex({ id: "Barbell_Hip_Thrust", name: "Barbell Hip Thrust", muscle_groups: ["Glutes"], secondary_groups: ["Hamstrings"] })];

const ANSWER = { type: "Strength", primary: ["Glutes", "Hamstrings"], secondary: ["Lower back"], equipment: "Kettlebell" };

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  resetExerciseAi();
  fetchMock = vi.fn(async () => reply(200, ANSWER));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("cleanClassification", () => {
  it("keeps a valid answer as it is", () => {
    expect(cleanClassification(ANSWER)).toEqual(ANSWER);
  });

  it("drops unknown types, muscles and equipment", () => {
    expect(cleanClassification({ type: "Yoga", primary: ["Chest", "Pecs", 3, null], secondary: ["chest", "Wings"], equipment: "Rocket" })).toEqual({
      type: null,
      primary: ["Chest"],
      secondary: [],
      equipment: null,
    });
  });

  it("takes a primary muscle out of secondary and removes duplicates", () => {
    expect(cleanClassification({ type: "Strength", primary: ["Chest", "Chest"], secondary: ["Chest", "Triceps", "Triceps"], equipment: null })).toEqual({
      type: "Strength",
      primary: ["Chest"],
      secondary: ["Triceps"],
      equipment: null,
    });
  });

  it(`caps each list at ${AI_MAX_MUSCLES}`, () => {
    const c = cleanClassification({ type: "Strength", primary: ["Chest", "Back", "Lats", "Traps"], secondary: ["Chest", "Biceps", "Triceps", "Forearms", "Neck"], equipment: "Other" });
    expect(c?.primary).toEqual(["Chest", "Back", "Lats"]);
    expect(c?.secondary).toEqual(["Biceps", "Triceps", "Forearms"]);
  });

  it("is no answer when no valid primary muscle is left", () => {
    expect(cleanClassification({ type: "Cardio", primary: ["Wings"], secondary: ["Chest"], equipment: "Barbell" })).toEqual(NO_CLASSIFICATION);
    expect(cleanClassification({})).toEqual(NO_CLASSIFICATION);
    expect(cleanClassification({ primary: "Chest" })).toEqual(NO_CLASSIFICATION);
  });

  it("is null for anything that is not an object", () => {
    for (const v of [null, "x", 3, [], undefined]) expect(cleanClassification(v)).toBeNull();
  });
});

describe("guessFromAi", () => {
  it("maps the answer to the form's guess", () => {
    expect(guessFromAi({ ...ANSWER, type: "Cardio" }, "Kettlebell swing")).toEqual({ category: "cardio", primary: ["Glutes", "Hamstrings"], secondary: ["Lower back"], equipment: "Kettlebell" });
  });

  it("takes missing equipment from the name, else leaves it out; a missing type is left out", () => {
    const g = guessFromAi({ ...ANSWER, type: null, equipment: null }, "Dumbbell swing");
    expect(g).toEqual({ primary: ["Glutes", "Hamstrings"], secondary: ["Lower back"], equipment: "Dumbbell" });
    expect(guessFromAi({ ...ANSWER, equipment: "Hoverboard" }, "Swing")).toEqual({ category: "strength", primary: ["Glutes", "Hamstrings"], secondary: ["Lower back"] });
  });

  it("is null for no answer", () => {
    expect(guessFromAi(NO_CLASSIFICATION, "x")).toBeNull();
    expect(guessFromAi("nope", "x")).toBeNull();
  });
});

describe("equipmentFromName and the rules (regression)", () => {
  it("finds the equipment the name states", () => {
    expect(equipmentFromName("Cable fly")).toBe("Machine/Cable");
    expect(equipmentFromName("KB swing")).toBe("Kettlebell");
    expect(equipmentFromName("Swing")).toBeNull();
  });

  it("guessFromRules still lets named equipment win", () => {
    expect(guessFromRules("Dumbbell row")).toMatchObject({ primary: ["Back", "Lats"], equipment: "Dumbbell" });
  });
});

describe("askAiForGuess", () => {
  it("sends only the trimmed name to the route and uses the answer", async () => {
    expect(await askAiForGuess("  Kettlebell swing ")).toMatchObject({ primary: ["Glutes", "Hamstrings"], equipment: "Kettlebell" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(CLASSIFY_ROUTE);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ name: "Kettlebell swing" });
  });

  it("asks once per name in a session, in any case, even while the first ask is pending", async () => {
    await Promise.all([askAiForGuess("Kettlebell swing"), askAiForGuess("kettlebell SWING")]);
    await askAiForGuess("Kettlebell swing");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // A server answer of "no answer" is kept too.
    fetchMock.mockResolvedValueOnce(reply(200, NO_CLASSIFICATION));
    expect(await askAiForGuess("Tuesday finisher")).toBeNull();
    expect(await askAiForGuess("Tuesday finisher")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not ask for an empty or over-long name", async () => {
    expect(await askAiForGuess("   ")).toBeNull();
    expect(await askAiForGuess("x".repeat(AI_NAME_MAX + 1))).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not ask while offline", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    expect(await askAiForGuess("Kettlebell swing")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [401, { error: "unauthorized" }],
    [429, { error: "rate_limited" }],
    [422, { error: "refused" }],
    [502, { error: "error" }],
    [400, { error: "invalid_request" }],
  ])("is null on %i", async (status, body) => {
    fetchMock.mockResolvedValueOnce(reply(status, body));
    expect(await askAiForGuess("Kettlebell swing")).toBeNull();
  });

  it("a 503 without the unavailable body is not kept and does not stop later asks", async () => {
    fetchMock.mockResolvedValueOnce(reply(503, { error: "busy" }));
    expect(await askAiForGuess("Kettlebell swing")).toBeNull();
    fetchMock.mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }));
    expect(await askAiForGuess("Kettlebell swing")).toBeNull();
    expect(await askAiForGuess("Kettlebell swing")).toMatchObject({ equipment: "Kettlebell" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([401, 429])("does not keep a %i, so the same name is asked again later", async (status) => {
    fetchMock.mockResolvedValueOnce(reply(status, { error: "x" }));
    expect(await askAiForGuess("Kettlebell swing")).toBeNull();
    expect(await askAiForGuess("Kettlebell swing")).toMatchObject({ equipment: "Kettlebell" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps a refusal or a bad-request answer for the session", async () => {
    fetchMock.mockResolvedValueOnce(reply(422, { error: "refused" }));
    expect(await askAiForGuess("Kettlebell swing")).toBeNull();
    expect(await askAiForGuess("Kettlebell swing")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops asking for the session once the route says AI is unavailable (503 {unavailable:true})", async () => {
    fetchMock.mockResolvedValueOnce(reply(503, { unavailable: true }));
    expect(await askAiForGuess("Kettlebell swing")).toBeNull();
    expect(await askAiForGuess("Sled push")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("is null on a network error or a bad body, and a network error may be retried", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await askAiForGuess("Kettlebell swing")).toBeNull();
    expect(await askAiForGuess("Kettlebell swing")).toMatchObject({ equipment: "Kettlebell" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockResolvedValueOnce(new Response("not json", { status: 200 }));
    expect(await askAiForGuess("Sled push")).toBeNull();
  });

  it(`gives up after ${AI_TIMEOUT_MS} ms`, async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))),
    );
    const pending = askAiForGuess("Kettlebell swing");
    await vi.advanceTimersByTimeAsync(AI_TIMEOUT_MS);
    expect(await pending).toBeNull();
  });
});

describe("guessExerciseWithAi", () => {
  it("uses the catalogue first and never asks the AI for a catalogue name", async () => {
    const ask = vi.fn(async () => null);
    expect(await guessExerciseWithAi("barbell hip thrusts", CATALOGUE, ask)).toMatchObject({ primary: ["Glutes"], equipment: "Barbell" });
    expect(ask).not.toHaveBeenCalled();
  });

  it("uses the AI answer before the keyword rules", async () => {
    const ai = { category: "strength" as const, primary: ["Forearms" as const], secondary: [], equipment: "Dumbbell" as const };
    expect(await guessExerciseWithAi("Cable curl", CATALOGUE, async () => ai)).toEqual(ai);
  });

  it("falls back to the keyword rules when the AI has no answer or fails", async () => {
    const rules = guessExercise("Cable curl", CATALOGUE);
    expect(await guessExerciseWithAi("Cable curl", CATALOGUE, async () => null)).toEqual(rules);
    expect(await guessExerciseWithAi("Cable curl", CATALOGUE, () => Promise.reject(new Error("boom")))).toEqual(rules);
    expect(await guessExerciseWithAi("Zzz mystery", CATALOGUE, async () => null)).toBeNull();
  });

  it("the keyword rules win when the AI disagrees on Strength versus Cardio", async () => {
    const cardio = { category: "cardio" as const, primary: ["Chest" as const], secondary: [], equipment: "Barbell" as const };
    expect(await guessExerciseWithAi("Bench press", CATALOGUE, async () => cardio)).toEqual(guessFromRules("Bench press"));
    const strength = { ...cardio, category: "strength" as const, primary: ["Quads" as const] };
    expect(await guessExerciseWithAi("Treadmill", CATALOGUE, async () => strength)).toEqual(guessFromRules("Treadmill"));
  });

  it("a type or equipment the AI leaves out comes from the rules, else stays out", async () => {
    const partial = { primary: ["Back" as const], secondary: [] };
    expect(await guessExerciseWithAi("Rowing machine", CATALOGUE, async () => partial)).toEqual({ ...partial, category: "cardio", equipment: "Machine/Cable" });
    expect(await guessExerciseWithAi("Zzz move", CATALOGUE, async () => partial)).toEqual(partial);
    // The AI's own equipment beats the rules' usual one when they agree on the type.
    expect(await guessExerciseWithAi("Cable curl", CATALOGUE, async () => ({ ...partial, category: "strength", equipment: "Bands" }))).toMatchObject({ category: "strength", equipment: "Bands" });
  });

  it("works through the real route call, and offline gives the rules", async () => {
    expect(await guessExerciseWithAi("Cable curl", CATALOGUE)).toMatchObject({ primary: ["Glutes", "Hamstrings"] });
    resetExerciseAi();
    vi.stubGlobal("navigator", { onLine: false });
    expect(await guessExerciseWithAi("Cable curl", CATALOGUE)).toMatchObject({ primary: ["Biceps"] });
  });
});
