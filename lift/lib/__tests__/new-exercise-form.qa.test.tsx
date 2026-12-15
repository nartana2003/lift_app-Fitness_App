// @vitest-environment jsdom
// QA: timing and failure cases of the New exercise form.
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import { NewExerciseForm } from "@/components/NewExerciseForm";

const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";

vi.mock("@/lib/catalogue", () => ({ loadCatalogue: async () => ({ list: [], byId: new Map() }) }));
vi.mock("@/components/routines/SaveFromLink", () => ({
  fetchLinkDetails: async () => null,
  fetchLinkThumbnail: async () => null,
}));
const shrink = vi.fn<(f: Blob) => Promise<string>>();
vi.mock("@/lib/exerciseMedia", async (orig) => ({ ...(await orig<typeof import("@/lib/exerciseMedia")>()), shrinkPhoto: (f: Blob) => shrink(f) }));

const nameBox = () => screen.getByPlaceholderText("e.g. Lever Hip Abduction");
const create = () => screen.getByRole("button", { name: "Create exercise" });
const row = (label: string) => screen.getByRole("button", { name: new RegExp(`^${label}`) });

async function typeName(name: string) {
  fireEvent.change(nameBox(), { target: { value: name } });
  fireEvent.blur(nameBox());
}

beforeEach(async () => {
  cleanup();
  await Promise.all(db.tables.map((t) => t.clear()));
  shrink.mockReset().mockResolvedValue(PHOTO);
});

describe("New exercise form", () => {
  it("keeps a photo that is still being processed when Create is tapped", async () => {
    let finish!: (v: string) => void;
    shrink.mockImplementation(() => new Promise<string>((r) => (finish = r)));
    const onCreated = vi.fn();
    render(<NewExerciseForm onCreated={onCreated} />);
    await typeName("Cable curl");
    await waitFor(() => expect(create()).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Photo file"), { target: { files: [new File(["x"], "a.jpg", { type: "image/jpeg" })] } });
    // Either Create waits for the photo, or the created exercise still gets it.
    if ((create() as HTMLButtonElement).disabled) return;
    fireEvent.click(create());
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    finish(PHOTO);
    await waitFor(async () => expect(await db.exercise_media.count()).toBe(1), { timeout: 500 });
  });

  it("a double tap on Create makes one exercise", async () => {
    const onCreated = vi.fn();
    render(<NewExerciseForm onCreated={onCreated} />);
    await typeName("Cable curl");
    await waitFor(() => expect(create()).toBeEnabled());
    const button = create();
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(await db.custom_exercises.count()).toBe(1);
  });

  it("renaming to another exercise refills an untouched form", async () => {
    render(<NewExerciseForm onCreated={vi.fn()} />);
    await typeName("Cable curl");
    await waitFor(() => expect(row("Primary muscles")).toHaveTextContent("Biceps"));
    await typeName("Treadmill");
    await waitFor(() => expect(row("Type")).toHaveTextContent("Cardio"));
    await typeName("Zzz");
    await waitFor(() => expect(row("Type")).toHaveTextContent("Strength"));
    expect(create()).toBeDisabled();
  });

  it("saves a manual override of type and muscles, never the same muscle twice", async () => {
    const onCreated = vi.fn();
    render(<NewExerciseForm onCreated={onCreated} />);
    await typeName("Cable curl");
    await waitFor(() => expect(row("Primary muscles")).toHaveTextContent("Biceps"));
    fireEvent.click(row("Type"));
    fireEvent.click(screen.getByRole("button", { name: "Cardio", pressed: false }));
    fireEvent.click(row("Primary muscles"));
    fireEvent.click(screen.getByRole("button", { name: "Forearms" }));
    fireEvent.click(create());
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect((await db.custom_exercises.toArray())[0]).toMatchObject({ category: "cardio", muscle_groups: ["Biceps", "Forearms"], secondary_groups: [] });
  });
});
