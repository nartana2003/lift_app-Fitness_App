// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import type { Exercise } from "@/lib/exercises";
import { NewExerciseForm } from "@/components/NewExerciseForm";
import { resetExerciseAi } from "@/lib/exerciseGuess";

const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";

const thrust: Exercise = {
  id: "Barbell_Hip_Thrust",
  name: "Barbell Hip Thrust",
  muscle_groups: ["Glutes"],
  secondary_groups: ["Hamstrings"],
  equipment: "Barbell",
  category: "powerlifting",
  mechanic: null,
  force: null,
  level: "beginner",
  instructions: [],
  image_urls: [],
  tiktok_url: "",
};

const catalogue = vi.fn(async () => ({ list: [thrust], byId: new Map([[thrust.id, thrust]]) }));
vi.mock("@/lib/catalogue", () => ({ loadCatalogue: () => catalogue() }));

const linkDetails = vi.fn(async (_url: string): Promise<{ title?: string } | null> => null);
const linkThumb = vi.fn(async (_url: string): Promise<string | null> => "https://cdn.test/cover.jpg");
vi.mock("@/components/routines/SaveFromLink", () => ({
  fetchLinkDetails: (u: string) => linkDetails(u),
  fetchLinkThumbnail: (u: string) => linkThumb(u),
}));

const shrink = vi.fn(async (_f: Blob) => PHOTO);
vi.mock("@/lib/exerciseMedia", async (orig) => ({ ...(await orig<typeof import("@/lib/exerciseMedia")>()), shrinkPhoto: (f: Blob) => shrink(f) }));

const nameBox = () => screen.getByPlaceholderText("e.g. Lever Hip Abduction");
const row = (label: string) => screen.getByRole("button", { name: new RegExp(`^${label}`) });

async function typeName(name: string) {
  fireEvent.change(nameBox(), { target: { value: name } });
  fireEvent.keyDown(nameBox(), { key: "Enter" });
  fireEvent.blur(nameBox());
}

function renderForm() {
  const onCreated = vi.fn();
  render(<NewExerciseForm onCreated={onCreated} />);
  return onCreated;
}

// The AI route (POST /api/ai/classify-exercise). Unavailable unless a test says otherwise.
const aiReply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const aiFetch = vi.fn(async (_url: string, _init?: RequestInit) => aiReply(503, { unavailable: true }));

beforeEach(async () => {
  resetExerciseAi();
  aiFetch.mockReset().mockImplementation(async () => aiReply(503, { unavailable: true }));
  vi.stubGlobal("fetch", aiFetch);
  await Promise.all(db.tables.map((t) => t.clear()));
  catalogue.mockClear();
  linkDetails.mockReset().mockResolvedValue(null);
  linkThumb.mockClear();
  shrink.mockReset().mockResolvedValue(PHOTO);
});

describe("New exercise form: layout", () => {
  it("shows Name, then one box with Type, Primary, Secondary and Equipment rows, all closed, then Photo, Video and Create", () => {
    renderForm();
    for (const [label, value] of [["Type", "Strength"], ["Primary muscles", "Choose"], ["Secondary muscles", "None"], ["Equipment", "Machine/Cable"]]) {
      expect(row(label)).toHaveTextContent(`${label}${value}`);
      expect(row(label)).toHaveAttribute("aria-expanded", "false");
    }
    expect(screen.queryByRole("button", { name: "Chest" })).toBeNull();
    expect(screen.getByText("Photo (optional)")).toBeInTheDocument();
    expect(screen.getByText("Video link (optional)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create exercise" })).toBeDisabled();
    expect(screen.getByText("Pick at least one primary muscle.")).toBeInTheDocument();
  });

  it("a row opens its chips on tap and closes on a second tap; one row is open at a time", () => {
    renderForm();
    fireEvent.click(row("Primary muscles"));
    expect(row("Primary muscles")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Chest" })).toBeInTheDocument();
    fireEvent.click(row("Equipment"));
    expect(row("Primary muscles")).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Dumbbell" })).toBeInTheDocument();
    fireEvent.click(row("Equipment"));
    expect(screen.queryByRole("button", { name: "Dumbbell" })).toBeNull();
  });
});

describe("New exercise form: muscles", () => {
  it("a primary muscle is disabled in secondary and taken out of it", () => {
    renderForm();
    fireEvent.click(row("Secondary muscles"));
    fireEvent.click(screen.getByRole("button", { name: "Chest" }));
    expect(row("Secondary muscles")).toHaveTextContent("Chest");
    fireEvent.click(row("Primary muscles"));
    fireEvent.click(screen.getByRole("button", { name: "Chest" }));
    expect(row("Primary muscles")).toHaveTextContent("Primary musclesChest");
    expect(row("Secondary muscles")).toHaveTextContent("Secondary musclesNone");
    fireEvent.click(row("Secondary muscles"));
    expect(screen.getByRole("button", { name: "Chest" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Triceps" })).toBeEnabled();
  });
});

describe("New exercise form: auto-fill", () => {
  it("fills from the catalogue when the name is a catalogue exercise", async () => {
    renderForm();
    await typeName("barbell hip thrust");
    expect(await screen.findByText("Filled in from the name. Tap anything to change it.")).toBeInTheDocument();
    expect(row("Primary muscles")).toHaveTextContent("Glutes");
    expect(row("Secondary muscles")).toHaveTextContent("Hamstrings");
    expect(row("Equipment")).toHaveTextContent("Barbell");
    expect(screen.getByRole("button", { name: "Create exercise" })).toBeEnabled();
  });

  it("falls back to the keyword rules, including the cardio type", async () => {
    renderForm();
    await typeName("Rowing machine");
    await waitFor(() => expect(row("Type")).toHaveTextContent("Cardio"));
    expect(row("Primary muscles")).toHaveTextContent("Back, Quads");
  });

  it("leaves the muscles empty when the name is not recognised, and clears an earlier guess", async () => {
    renderForm();
    await typeName("Cable curl");
    await waitFor(() => expect(row("Primary muscles")).toHaveTextContent("Biceps"));
    await typeName("Zzz mystery move");
    expect(await screen.findByText("Could not tell from the name. Pick below.")).toBeInTheDocument();
    expect(row("Primary muscles")).toHaveTextContent("Choose");
    expect(row("Type")).toHaveTextContent("Strength");
  });

  it("never overwrites a choice the user made, and offers Use suggestion", async () => {
    renderForm();
    fireEvent.click(row("Equipment"));
    fireEvent.click(screen.getByRole("button", { name: "Kettlebell" }));
    await typeName("Cable curl");
    const use = await screen.findByRole("button", { name: "Use suggestion" });
    expect(screen.getByText("Edited by you.")).toBeInTheDocument();
    expect(row("Primary muscles")).toHaveTextContent("Choose");
    expect(row("Equipment")).toHaveTextContent("Kettlebell");
    fireEvent.click(use);
    expect(row("Primary muscles")).toHaveTextContent("Biceps");
    expect(row("Equipment")).toHaveTextContent("Machine/Cable");
    expect(screen.getByText("Filled in from the name. Tap anything to change it.")).toBeInTheDocument();
    // Changing the type after the fill also stops the next fill.
    fireEvent.click(row("Type"));
    fireEvent.click(screen.getByRole("button", { name: "Cardio", pressed: false }));
    await typeName("Leg press");
    await screen.findByRole("button", { name: "Use suggestion" });
    expect(row("Primary muscles")).toHaveTextContent("Biceps");
    expect(row("Type")).toHaveTextContent("Cardio");
  });

  it("offers no Use suggestion when there is nothing to suggest", async () => {
    renderForm();
    fireEvent.click(row("Type"));
    fireEvent.click(screen.getByRole("button", { name: "Cardio", pressed: false }));
    await typeName("Zzz mystery move");
    await waitFor(() => expect(catalogue).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Use suggestion" })).toBeNull();
    expect(screen.queryByText("Could not tell from the name. Pick below.")).toBeNull();
  });

  it("an empty name shows no note", async () => {
    renderForm();
    fireEvent.blur(nameBox());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("still guesses from the rules when the catalogue cannot load (offline)", async () => {
    catalogue.mockRejectedValueOnce(new Error("offline"));
    renderForm();
    await typeName("Cable curl");
    await waitFor(() => expect(row("Primary muscles")).toHaveTextContent("Biceps"));
  });

  it("an empty name is prefilled from the video post title and auto-filled from it", async () => {
    linkDetails.mockResolvedValue({ title: "Hip thrust form" });
    renderForm();
    const video = screen.getByPlaceholderText("TikTok, Instagram or YouTube link");
    fireEvent.change(video, { target: { value: "https://www.tiktok.com/@coach/video/1" } });
    fireEvent.blur(video);
    await waitFor(() => expect(nameBox()).toHaveValue("Hip thrust form"));
    await waitFor(() => expect(row("Primary muscles")).toHaveTextContent("Glutes"));
  });

  it("a name the user typed is never replaced by the post title", async () => {
    linkDetails.mockResolvedValue({ title: "Hip thrust form" });
    renderForm();
    fireEvent.change(nameBox(), { target: { value: "My lift" } });
    const video = screen.getByPlaceholderText("TikTok, Instagram or YouTube link");
    fireEvent.change(video, { target: { value: "https://www.tiktok.com/@coach/video/1" } });
    fireEvent.blur(video);
    expect(linkDetails).not.toHaveBeenCalled();
    expect(nameBox()).toHaveValue("My lift");
  });
});

describe("New exercise form: create", () => {
  it("saves type, primary, secondary and equipment, and queues it for sync", async () => {
    const onCreated = renderForm();
    await typeName("Rowing machine");
    await waitFor(() => expect(row("Type")).toHaveTextContent("Cardio"));
    fireEvent.click(screen.getByRole("button", { name: "Create exercise" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    const id = onCreated.mock.calls[0][0] as string;
    expect(await db.custom_exercises.get(id)).toMatchObject({
      name: "Rowing machine",
      category: "cardio",
      muscle_groups: ["Back", "Quads"],
      secondary_groups: ["Hamstrings", "Biceps"],
      equipment: "Machine/Cable",
    });
    expect((await db.outbox.toArray()).map((o) => [o.table, o.row.category])).toEqual([["exercises", "cardio"]]);
    expect(await db.exercise_media.get(id)).toBeUndefined();
  });

  it("keeps the video link with its thumbnail as before (regression)", async () => {
    const onCreated = renderForm();
    fireEvent.change(nameBox(), { target: { value: "Zzz link lift" } });
    fireEvent.click(row("Primary muscles"));
    fireEvent.click(screen.getByRole("button", { name: "Chest" }));
    fireEvent.change(screen.getByPlaceholderText("TikTok, Instagram or YouTube link"), { target: { value: "https://www.tiktok.com/@coach/video/1" } });
    fireEvent.click(screen.getByRole("button", { name: "Create exercise" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    const row1 = await db.custom_exercises.get(onCreated.mock.calls[0][0]);
    expect(row1).toMatchObject({ category: "strength", video_url: "https://www.tiktok.com/@coach/video/1", image_urls: ["https://cdn.test/cover.jpg"] });
  });

  it("a photo is shrunk, shown, can be removed, and is saved as the exercise's own photo", async () => {
    const onCreated = renderForm();
    fireEvent.change(nameBox(), { target: { value: "Zzz photo lift" } });
    fireEvent.click(row("Primary muscles"));
    fireEvent.click(screen.getByRole("button", { name: "Chest" }));
    const file = new File(["x"], "p.jpg", { type: "image/jpeg" });
    fireEvent.change(screen.getByLabelText("Photo file"), { target: { files: [file] } });
    expect(await screen.findByRole("img", { name: "Your photo" })).toHaveAttribute("src", PHOTO);
    expect(shrink).toHaveBeenCalledWith(file);
    // Tap to remove, then add it again.
    fireEvent.click(screen.getByRole("button", { name: /Photo added/ }));
    expect(screen.queryByRole("img", { name: "Your photo" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Photo file"), { target: { files: [file] } });
    await screen.findByRole("img", { name: "Your photo" });
    fireEvent.click(screen.getByRole("button", { name: "Create exercise" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    const id = onCreated.mock.calls[0][0] as string;
    expect(await db.exercise_media.get(id)).toMatchObject({ photo: PHOTO, video_url: null });
    expect((await db.outbox.toArray()).map((o) => o.table)).toEqual(["exercises", "exercise_media"]);
  });

  it("Type is two pressed-state buttons, like the chips in the other rows", () => {
    renderForm();
    fireEvent.click(row("Type"));
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByRole("button", { name: "Strength" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Cardio" }));
    expect(screen.getByRole("button", { name: "Cardio" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Strength" })).toHaveAttribute("aria-pressed", "false");
    expect(row("Type")).toHaveTextContent("TypeCardio");
  });

  it("Create cannot be tapped while a photo is being prepared", async () => {
    let finish!: (v: string) => void;
    shrink.mockImplementationOnce(() => new Promise<string>((r) => (finish = r)));
    renderForm();
    fireEvent.change(nameBox(), { target: { value: "Zzz photo lift" } });
    fireEvent.click(row("Primary muscles"));
    fireEvent.click(screen.getByRole("button", { name: "Chest" }));
    expect(screen.getByRole("button", { name: "Create exercise" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Photo file"), { target: { files: [new File(["x"], "p.jpg", { type: "image/jpeg" })] } });
    expect(await screen.findByText("Preparing photo…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create exercise" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Preparing photo/ })).toBeDisabled();
    finish(PHOTO);
    await waitFor(() => expect(screen.getByRole("button", { name: "Create exercise" })).toBeEnabled());
    expect(screen.getByRole("img", { name: "Your photo" })).toBeInTheDocument();
  });

  it("a photo that fails to save says so, keeps one exercise, and retries only the photo", async () => {
    const media = await import("@/lib/exerciseMedia");
    const save = vi.spyOn(media, "saveExerciseMedia").mockRejectedValueOnce(new Error("disk full"));
    const onCreated = renderForm();
    fireEvent.change(nameBox(), { target: { value: "Zzz photo lift" } });
    fireEvent.click(row("Primary muscles"));
    fireEvent.click(screen.getByRole("button", { name: "Chest" }));
    fireEvent.change(screen.getByLabelText("Photo file"), { target: { files: [new File(["x"], "p.jpg", { type: "image/jpeg" })] } });
    await screen.findByRole("img", { name: "Your photo" });
    fireEvent.click(screen.getByRole("button", { name: "Create exercise" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The exercise is saved, but its photo is not.");
    expect(onCreated).not.toHaveBeenCalled();
    // Try again: the same exercise gets the photo; no second exercise.
    fireEvent.click(screen.getByRole("button", { name: "Create exercise" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    const id = onCreated.mock.calls[0][0] as string;
    expect(await db.custom_exercises.count()).toBe(1);
    expect(await db.exercise_media.get(id)).toMatchObject({ photo: PHOTO });
    save.mockRestore();
  });

  it("a retry after the exercise was deleted meanwhile makes it again, with the photo", async () => {
    const media = await import("@/lib/exerciseMedia");
    const save = vi.spyOn(media, "saveExerciseMedia").mockRejectedValueOnce(new Error("disk full"));
    const onCreated = renderForm();
    fireEvent.change(nameBox(), { target: { value: "Zzz photo lift" } });
    fireEvent.click(row("Primary muscles"));
    fireEvent.click(screen.getByRole("button", { name: "Chest" }));
    fireEvent.change(screen.getByLabelText("Photo file"), { target: { files: [new File(["x"], "p.jpg", { type: "image/jpeg" })] } });
    await screen.findByRole("img", { name: "Your photo" });
    fireEvent.click(screen.getByRole("button", { name: "Create exercise" }));
    await screen.findByRole("alert");
    const [first] = await db.custom_exercises.toArray();
    await db.custom_exercises.delete(first.id);
    fireEvent.click(screen.getByRole("button", { name: "Create exercise" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    const id = onCreated.mock.calls[0][0] as string;
    expect(id).not.toBe(first.id);
    expect(await db.custom_exercises.get(id)).toMatchObject({ name: "Zzz photo lift", muscle_groups: ["Chest"] });
    expect(await db.exercise_media.get(id)).toMatchObject({ photo: PHOTO });
    save.mockRestore();
  });

  it("after a failed photo save, removing the photo goes on without it", async () => {
    const media = await import("@/lib/exerciseMedia");
    const save = vi.spyOn(media, "saveExerciseMedia").mockRejectedValueOnce(new Error("disk full"));
    const onCreated = renderForm();
    fireEvent.change(nameBox(), { target: { value: "Zzz photo lift" } });
    fireEvent.click(row("Primary muscles"));
    fireEvent.click(screen.getByRole("button", { name: "Chest" }));
    fireEvent.change(screen.getByLabelText("Photo file"), { target: { files: [new File(["x"], "p.jpg", { type: "image/jpeg" })] } });
    await screen.findByRole("img", { name: "Your photo" });
    fireEvent.click(screen.getByRole("button", { name: "Create exercise" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: /Photo added/ }));
    fireEvent.click(screen.getByRole("button", { name: "Create exercise" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(await db.custom_exercises.count()).toBe(1);
    expect(await db.exercise_media.count()).toBe(0);
    save.mockRestore();
  });

  it("a photo that cannot be used shows an error and adds nothing", async () => {
    shrink.mockRejectedValueOnce(new Error("bad"));
    renderForm();
    fireEvent.change(screen.getByLabelText("Photo file"), { target: { files: [new File(["x"], "p.heic")] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("That photo could not be used. Try another one.");
    expect(screen.queryByRole("img", { name: "Your photo" })).toBeNull();
  });
});

describe("New exercise form: AI auto-fill", () => {
  const SWING = { type: "Strength", primary: ["Glutes", "Hamstrings"], secondary: ["Lower back"], equipment: "Kettlebell" };

  /** A route answer the test releases by hand. */
  function heldAnswer() {
    let release!: (r: Response) => void;
    aiFetch.mockImplementationOnce(() => new Promise<Response>((r) => (release = r)));
    return (body: unknown) => release(aiReply(200, body));
  }

  it("fills from the AI for a name the catalogue does not know, sending only the name", async () => {
    aiFetch.mockResolvedValueOnce(aiReply(200, SWING));
    const onCreated = renderForm();
    await typeName("Kettlebell swing");
    await waitFor(() => expect(row("Primary muscles")).toHaveTextContent("Glutes, Hamstrings"));
    expect(row("Secondary muscles")).toHaveTextContent("Lower back");
    expect(row("Equipment")).toHaveTextContent("Kettlebell");
    expect(screen.getByText("Filled in from the name. Tap anything to change it.")).toBeInTheDocument();
    expect(aiFetch).toHaveBeenCalledTimes(1);
    const [url, init] = aiFetch.mock.calls[0];
    expect(url).toBe("/api/ai/classify-exercise");
    expect(JSON.parse(init!.body as string)).toEqual({ name: "Kettlebell swing" });
    fireEvent.click(screen.getByRole("button", { name: "Create exercise" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(await db.custom_exercises.get(onCreated.mock.calls[0][0])).toMatchObject({ muscle_groups: ["Glutes", "Hamstrings"], secondary_groups: ["Lower back"], equipment: "Kettlebell" });
  });

  it("never asks the AI for a catalogue name", async () => {
    renderForm();
    await typeName("Barbell hip thrust");
    await screen.findByText("Filled in from the name. Tap anything to change it.");
    expect(aiFetch).not.toHaveBeenCalled();
  });

  it("drops values the app does not know from the AI answer", async () => {
    aiFetch.mockResolvedValueOnce(aiReply(200, { type: "Cardio", primary: ["Quads", "Legs"], secondary: ["Quads", "Calves"], equipment: "Sled" }));
    renderForm();
    await typeName("Sled push");
    await waitFor(() => expect(row("Type")).toHaveTextContent("Cardio"));
    expect(row("Primary muscles")).toHaveTextContent("Primary musclesQuads");
    expect(row("Secondary muscles")).toHaveTextContent("Secondary musclesCalves");
    // No valid equipment and none in the name: the current value stays.
    expect(row("Equipment")).toHaveTextContent("Machine/Cable");
  });

  it("uses the keyword rules when the AI says Cardio for a strength name", async () => {
    aiFetch.mockResolvedValueOnce(aiReply(200, { type: "Cardio", primary: ["Chest"], secondary: [], equipment: "Barbell" }));
    renderForm();
    await typeName("Incline bench press");
    await waitFor(() => expect(aiFetch).toHaveBeenCalled());
    await waitFor(() => expect(row("Primary muscles")).toHaveTextContent("Chest"));
    expect(row("Type")).toHaveTextContent("Strength");
    expect(row("Secondary muscles")).toHaveTextContent("Shoulders, Triceps");
  });

  it("an AI answer with no type keeps the type already shown when the rules do not know the name", async () => {
    aiFetch
      .mockResolvedValueOnce(aiReply(200, { type: null, primary: [], secondary: [], equipment: null }))
      .mockResolvedValueOnce(aiReply(200, { type: null, primary: ["Quads"], secondary: [], equipment: null }));
    renderForm();
    await typeName("Treadmill");
    await waitFor(() => expect(row("Type")).toHaveTextContent("Cardio"));
    await typeName("Zzz prowler");
    await waitFor(() => expect(row("Primary muscles")).toHaveTextContent("Primary musclesQuads"));
    expect(row("Type")).toHaveTextContent("Cardio");
    fireEvent.click(row("Equipment"));
    fireEvent.click(screen.getByRole("button", { name: "Kettlebell" }));
    fireEvent.click(screen.getByRole("button", { name: "Use suggestion" }));
    // Use suggestion also leaves out what the answer left out.
    expect(row("Primary muscles")).toHaveTextContent("Primary musclesQuads");
    expect(row("Equipment")).toHaveTextContent("Kettlebell");
  });

  it.each([
    ["unavailable", () => aiReply(503, { unavailable: true })],
    ["signed out", () => aiReply(401, { error: "unauthorized" })],
    ["rate limited", () => aiReply(429, { error: "rate_limited" })],
    ["refused", () => aiReply(422, { error: "refused" })],
    ["no answer", () => aiReply(200, { type: null, primary: [], secondary: [], equipment: null })],
  ])("falls back to the keyword rules when the AI is %s", async (_label, answer) => {
    aiFetch.mockResolvedValueOnce(answer());
    renderForm();
    await typeName("Cable curl");
    await waitFor(() => expect(row("Primary muscles")).toHaveTextContent("Biceps"));
    expect(row("Equipment")).toHaveTextContent("Machine/Cable");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("falls back to the rules on a network error", async () => {
    aiFetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderForm();
    await typeName("Cable curl");
    await waitFor(() => expect(row("Primary muscles")).toHaveTextContent("Biceps"));
  });

  it("offline: no request, the rules fill in", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    renderForm();
    await typeName("Cable curl");
    await waitFor(() => expect(row("Primary muscles")).toHaveTextContent("Biceps"));
    expect(aiFetch).not.toHaveBeenCalled();
    online.mockRestore();
  });

  it("shows a quiet busy note while it waits, and Create still works", async () => {
    const answer = heldAnswer();
    const onCreated = renderForm();
    await typeName("Kettlebell swing");
    expect(await screen.findByText("Checking the name…")).toBeInTheDocument();
    fireEvent.click(row("Primary muscles"));
    fireEvent.click(screen.getByRole("button", { name: "Chest" }));
    expect(screen.getByRole("button", { name: "Create exercise" })).toBeEnabled();
    answer(SWING);
    await waitFor(() => expect(screen.queryByText("Checking the name…")).toBeNull());
    // The user picked a muscle while it waited: their choice wins, the answer is offered.
    expect(row("Primary muscles")).toHaveTextContent("Primary musclesChest");
    expect(screen.getByText("Edited by you.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use suggestion" }));
    expect(row("Primary muscles")).toHaveTextContent("Glutes, Hamstrings");
    fireEvent.click(screen.getByRole("button", { name: "Create exercise" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
  });

  it("never overwrites a choice made before the name", async () => {
    aiFetch.mockResolvedValueOnce(aiReply(200, SWING));
    renderForm();
    fireEvent.click(row("Equipment"));
    fireEvent.click(screen.getByRole("button", { name: "Dumbbell" }));
    await typeName("Kettlebell swing");
    await screen.findByText("Edited by you.");
    expect(row("Equipment")).toHaveTextContent("Dumbbell");
    expect(row("Primary muscles")).toHaveTextContent("Choose");
  });

  it("ignores a late answer for a name the user has since changed", async () => {
    const answer = heldAnswer();
    renderForm();
    await typeName("Kettlebell swing");
    await screen.findByText("Checking the name…");
    await typeName("Cable curl");
    await waitFor(() => expect(row("Primary muscles")).toHaveTextContent("Biceps"));
    answer(SWING);
    await new Promise((r) => setTimeout(r, 20));
    expect(row("Primary muscles")).toHaveTextContent("Primary musclesBiceps");
    expect(nameBox()).toHaveValue("Cable curl");
  });

  it("asks once per name in a session", async () => {
    aiFetch.mockResolvedValue(aiReply(200, SWING));
    renderForm();
    await typeName("Kettlebell swing");
    await waitFor(() => expect(row("Primary muscles")).toHaveTextContent("Glutes"));
    await typeName("Cable curl");
    await waitFor(() => expect(aiFetch).toHaveBeenCalledTimes(2));
    await typeName("kettlebell swing");
    await waitFor(() => expect(row("Equipment")).toHaveTextContent("Kettlebell"));
    expect(aiFetch).toHaveBeenCalledTimes(2);
  });
});
