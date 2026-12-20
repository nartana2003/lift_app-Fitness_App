// @vitest-environment jsdom
import { Suspense } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { db } from "@/lib/offline/db";
import { createCustomExercise } from "@/lib/customExercises";
import { renameExercise } from "@/lib/renames";

const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace, back: vi.fn() }),
  usePathname: () => "/exercises/squat",
}));

// Photo shrinking needs a real browser (canvas) and the cover lookup the network: both are faked here.
const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const COVER = "https://p16.tiktokcdn.com/cover.jpg";
const shrinkPhoto = vi.fn(async (_file: Blob) => PHOTO);
const fetchLinkThumbnail = vi.fn(async (url: string) => (url.includes("tiktok.com") || url.includes("youtube.com") ? COVER : null));
// Remove runs the real code unless a test holds it back.
const removeMedia = vi.fn<(id: string) => Promise<void>>();
vi.mock("@/lib/exerciseMedia", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/exerciseMedia")>();
  removeMedia.mockImplementation(real.removeExerciseMedia);
  return { ...real, shrinkPhoto: (f: Blob) => shrinkPhoto(f), removeExerciseMedia: (id: string) => removeMedia(id) };
});
vi.mock("@/components/routines/SaveFromLink", async (importOriginal) => ({ ...(await importOriginal<object>()), fetchLinkThumbnail: (u: string) => fetchLinkThumbnail(u) }));

const { default: ExerciseDetail } = await import("@/app/(tabs)/exercises/[id]/page");

const SQUAT = {
  id: "squat", name: "Barbell Squat", muscle_groups: ["Quads"], secondary_groups: ["Glutes"], equipment: "Barbell", category: "strength",
  mechanic: null, force: null, level: "beginner", instructions: [], image_urls: ["https://img.test/s0.jpg", "https://img.test/s1.jpg"],
  tiktok_url: "https://www.tiktok.com/search?q=squat",
};

// The catalogue is fetched once per module; the first test holds it back to see the loading state.
let releaseCatalogue: () => void = () => {};
beforeAll(() => {
  const ready = new Promise<void>((r) => (releaseCatalogue = r));
  vi.stubGlobal("fetch", vi.fn(() => ready.then(() => ({ json: () => Promise.resolve([SQUAT]) }))));
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(async () => {
  replace.mockReset();
  shrinkPhoto.mockClear();
  removeMedia.mockClear();
  fetchLinkThumbnail.mockClear();
  await Promise.all(db.tables.map((t) => t.clear()));
});

async function open(id: string, from?: string) {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <ExerciseDetail params={Promise.resolve({ id })} searchParams={Promise.resolve({ from })} />
      </Suspense>,
    );
  });
}

const dialog = () => screen.getByRole("dialog");
/** Opens a custom exercise's menu and picks an item. */
async function fromMenu(item: "Rename" | "Delete exercise") {
  fireEvent.click(await screen.findByRole("button", { name: "Exercise options" }));
  fireEvent.click(within(dialog()).getByRole("button", { name: item }));
}

describe("exercise detail page: loading and not found", () => {
  it("shows the header with a back link and a loading message until the catalogue arrives", async () => {
    await open("squat", "workout");
    expect(screen.getByRole("status")).toHaveTextContent("Loading exercise");
    expect(screen.getByLabelText("Back")).toHaveAttribute("href", "/workout");
    await act(async () => releaseCatalogue());
    expect(await screen.findByRole("heading", { level: 1, name: "Barbell Squat" })).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("says the exercise was not found under the header", async () => {
    await open("nope");
    expect(await screen.findByText(/Exercise not found/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Not found" })).toBeInTheDocument();
    expect(screen.getByLabelText("Back")).toHaveAttribute("href", "/exercises");
  });
});

describe("exercise detail page: no photos", () => {
  it("shows the muscle figure in the picture box for an exercise without photos", async () => {
    const custom = await createCustomExercise({ name: "My thrust", muscle_groups: ["Glutes"], equipment: "Barbell" });
    await open(custom.id);
    const tile = await screen.findByRole("img", { name: "No photo of My thrust" });
    // The 4:3 box holds the figure, at the same height as before, with the camera button over its corner.
    expect(tile.parentElement).toHaveClass("relative", "aspect-[4/3]", "rounded-xl", "bg-surface-2");
    expect(tile).toHaveClass("h-[70%]");
    expect(tile.firstElementChild).toHaveClass("h-[90%]");
    const cam = within(tile.parentElement!).getByRole("button", { name: "Add photo or video" });
    expect(cam).toHaveClass("absolute", "right-2", "bottom-2", "size-11", "rounded-full", "border", "border-border", "bg-surface", "text-text");
    expect(cam).toHaveTextContent("");
    expect(cam.querySelector("svg")).toHaveClass("size-5");
    expect(screen.getAllByRole("button", { name: "Add photo or video" })).toHaveLength(1);
  });
});

describe("exercise detail page: rename", () => {
  it("Rename is a real pill button without an underline", async () => {
    await open("squat");
    const rename = await screen.findByRole("button", { name: "Rename" });
    expect(rename).toHaveAttribute("type", "button");
    expect(rename).toHaveClass("rounded-full", "bg-surface-2", "min-h-11", "text-sm", "font-semibold");
    expect(rename).not.toHaveClass("underline");
  });

  it("opens a labelled modal dialog with focus in the name field, saves, and gives focus back", async () => {
    await open("squat");
    const rename = await screen.findByRole("button", { name: "Rename" });
    rename.focus();
    fireEvent.click(rename);
    expect(dialog()).toHaveAttribute("aria-modal", "true");
    expect(screen.getByRole("dialog", { name: "Rename exercise" })).toBeInTheDocument();
    const input = screen.getByRole("textbox", { name: "Exercise name" });
    expect(input).toHaveFocus();
    expect(input).toHaveValue("Barbell Squat");
    fireEvent.change(input, { target: { value: "  Back Squat  " } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save name" })));
    expect(await screen.findByRole("heading", { level: 1, name: "Back Squat" })).toBeInTheDocument();
    // The sheet closes once the save (local write and sync queue) has finished, which can be just after the heading updates.
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // The old name is not repeated on the page; it shows only in the Rename sheet.
    expect(screen.queryByText(/Originally/)).not.toBeInTheDocument();
    // Focus goes back in the sheet's unmount cleanup, which can land after the heading update under load.
    await waitFor(() => expect(screen.getByRole("button", { name: "Rename" })).toHaveFocus());
  });

  it("saves with Enter and does not save an empty name", async () => {
    await open("squat");
    fireEvent.click(await screen.findByRole("button", { name: "Rename" }));
    const input = screen.getByRole("textbox", { name: "Exercise name" });
    fireEvent.change(input, { target: { value: "   " } });
    expect(screen.getByRole("button", { name: "Save name" })).toBeDisabled();
    await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
    expect(dialog()).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "Low Bar Squat" } });
    await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Low Bar Squat" })).toBeInTheDocument();
  });

  it("Cancel, Escape and a tap outside all close without renaming", async () => {
    await open("squat");
    const rename = await screen.findByRole("button", { name: "Rename" });

    rename.focus();
    fireEvent.click(rename);
    fireEvent.change(screen.getByRole("textbox", { name: "Exercise name" }), { target: { value: "Nope" } });
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(rename).toHaveFocus();

    fireEvent.click(rename);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(rename).toHaveFocus();

    fireEvent.click(rename);
    fireEvent.click(dialog()); // inside the sheet: stays open
    expect(dialog()).toBeInTheDocument();
    fireEvent.click(dialog().parentElement!);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    expect(screen.getByRole("heading", { level: 1, name: "Barbell Squat" })).toBeInTheDocument();
    expect(await db.meta.get("renames")).toBeUndefined();
    expect(await db.exercise_renames.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it("keeps Tab and Shift+Tab inside the dialog", async () => {
    await renameExercise("squat", "Back Squat");
    await open("squat");
    fireEvent.click(await screen.findByRole("button", { name: "Rename" }));
    const input = screen.getByRole("textbox", { name: "Exercise name" });
    const cancel = within(dialog()).getByRole("button", { name: "Cancel" });
    const save = within(dialog()).getByRole("button", { name: "Save name" });
    expect(input).toHaveFocus();

    // Shift+Tab on the first control wraps to the last.
    expect(fireEvent.keyDown(document, { key: "Tab", shiftKey: true })).toBe(false);
    expect(cancel).toHaveFocus();
    // Tab on the last control wraps to the first.
    expect(fireEvent.keyDown(document, { key: "Tab" })).toBe(false);
    expect(input).toHaveFocus();
    // In the middle the browser moves focus as usual.
    save.focus();
    expect(fireEvent.keyDown(document, { key: "Tab" })).toBe(true);
    expect(fireEvent.keyDown(document, { key: "Tab", shiftKey: true })).toBe(true);
    // Focus that escaped the sheet is pulled back in, either way.
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(input).toHaveFocus();
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(cancel).toHaveFocus();
  });

  it("skips a disabled Save when wrapping", async () => {
    await open("squat");
    fireEvent.click(await screen.findByRole("button", { name: "Rename" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Exercise name" }), { target: { value: "" } });
    within(dialog()).getByRole("button", { name: "Cancel" }).focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(screen.getByRole("textbox", { name: "Exercise name" })).toHaveFocus();
  });

  it("other keys do not close the sheet", async () => {
    await open("squat");
    fireEvent.click(await screen.findByRole("button", { name: "Rename" }));
    fireEvent.keyDown(document, { key: "a" });
    expect(dialog()).toBeInTheDocument();
  });

  it("resets a renamed exercise to its original name", async () => {
    await renameExercise("squat", "Back Squat");
    await open("squat");
    expect(await screen.findByRole("heading", { level: 1, name: "Back Squat" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(within(dialog()).getByText("Original: Barbell Squat")).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Reset to original" })));
    expect(await screen.findByRole("heading", { level: 1, name: "Barbell Squat" })).toBeInTheDocument();
    expect(screen.queryByText(/Originally/)).not.toBeInTheDocument();
    // The reset is kept as a row with no name, so it syncs to other devices.
    expect((await db.exercise_renames.get("squat"))?.name).toBeNull();
  });

  it("shows a rename that arrived from another device (sync writes the table)", async () => {
    await db.exercise_renames.put({ exercise_id: "squat", name: "Synced Squat", updated_at: "2026-12-01T10:00:00.000Z" });
    await open("squat");
    expect(await screen.findByRole("heading", { level: 1, name: "Synced Squat" })).toBeInTheDocument();
    await act(async () => {
      await db.exercise_renames.put({ exercise_id: "squat", name: null, updated_at: "2026-12-02T10:00:00.000Z" });
    });
    expect(await screen.findByRole("heading", { level: 1, name: "Barbell Squat" })).toBeInTheDocument();
  });

  it("offers no reset for an exercise that was never renamed", async () => {
    await open("squat");
    fireEvent.click(await screen.findByRole("button", { name: "Rename" }));
    expect(within(dialog()).queryByRole("button", { name: /Reset to/ })).not.toBeInTheDocument();
  });
});

describe("exercise detail page: delete and links", () => {
  it("a built-in exercise keeps Rename, has no menu or delete button and links to TikTok", async () => {
    await open("squat");
    await screen.findByRole("heading", { level: 1, name: "Barbell Squat" });
    expect(screen.getByRole("button", { name: "Rename" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Exercise options" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete exercise" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Watch on TikTok" })).toHaveAttribute("href", SQUAT.tiktok_url);
  });

  it("a custom exercise has a round options button in place of Rename and no delete button on the page", async () => {
    const row = await createCustomExercise({ name: "Cable Kickback" });
    await open(row.id);
    const more = await screen.findByRole("button", { name: "Exercise options" });
    expect(more).toHaveClass("size-11", "rounded-full", "bg-surface-2");
    expect(more.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("button", { name: "Rename" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete exercise" })).not.toBeInTheDocument();
  });

  it("the menu lists Rename, Delete exercise and Cancel; Cancel and Escape close it and give focus back", async () => {
    const row = await createCustomExercise({ name: "Cable Kickback" });
    await open(row.id);
    const more = await screen.findByRole("button", { name: "Exercise options" });
    more.focus();
    fireEvent.click(more);
    expect(screen.getByRole("dialog", { name: "Exercise options" })).toHaveAttribute("aria-modal", "true");
    expect(within(dialog()).getAllByRole("button").map((b) => b.textContent)).toEqual(["Rename", "Delete exercise", "Cancel"]);
    expect(within(dialog()).getByRole("button", { name: "Delete exercise" })).toHaveClass("text-bad");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(more).toHaveFocus();
    fireEvent.click(more);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(more).toHaveFocus();
  });

  it("renames a custom exercise through the menu and gives focus back to the options button", async () => {
    const row = await createCustomExercise({ name: "Cable Kickback" });
    await open(row.id);
    const more = await screen.findByRole("button", { name: "Exercise options" });
    more.focus();
    await fromMenu("Rename");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    const input = screen.getByRole("textbox", { name: "Exercise name" });
    expect(input).toHaveFocus();
    expect(input).toHaveValue("Cable Kickback");
    fireEvent.change(input, { target: { value: "Glute Kickback" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save name" })));
    expect(await screen.findByRole("heading", { level: 1, name: "Glute Kickback" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(more).toHaveFocus());
  });

  it("deletes a custom exercise from a destructive, labelled sheet", async () => {
    const row = await createCustomExercise({ name: "Cable Kickback", muscle_groups: ["Glutes"] });
    await open(row.id);
    await fromMenu("Delete exercise");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("dialog", { name: "Delete Cable Kickback?" })).toHaveAttribute("aria-modal", "true");
    const confirm = within(dialog()).getByRole("button", { name: "Delete" });
    expect(confirm).toHaveClass("text-bad");
    expect(confirm).not.toHaveClass("btn-primary");
    // Focus starts on Cancel, not on the destructive button.
    expect(within(dialog()).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await act(async () => fireEvent.click(confirm));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/exercises"));
    expect(await db.custom_exercises.get(row.id)).toBeUndefined();
  });

  it("Enter on the opened delete sheet does not delete", async () => {
    const row = await createCustomExercise({ name: "Cable Kickback" });
    await open(row.id);
    await fromMenu("Delete exercise");
    const cancel = within(dialog()).getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveFocus();
    // Enter activates the focused button: Cancel.
    fireEvent.keyDown(cancel, { key: "Enter" });
    fireEvent.click(cancel);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(await db.custom_exercises.get(row.id)).toBeDefined();
    expect(replace).not.toHaveBeenCalled();
  });

  it("Cancel and Escape keep the custom exercise", async () => {
    const row = await createCustomExercise({ name: "Cable Kickback" });
    await open(row.id);
    const more = await screen.findByRole("button", { name: "Exercise options" });
    more.focus();
    await fromMenu("Delete exercise");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(more).toHaveFocus();
    await fromMenu("Delete exercise");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(await db.custom_exercises.get(row.id)).toBeDefined();
    expect(replace).not.toHaveBeenCalled();
  });

  it("the original-video link has an icon, not a text glyph", async () => {
    const row = await createCustomExercise({ name: "Video Press", video_url: "https://www.tiktok.com/@a/video/1" });
    await open(row.id);
    const link = await screen.findByRole("link", { name: "Watch original TikTok video" });
    expect(link).toHaveAttribute("href", "https://www.tiktok.com/@a/video/1");
    expect(link.textContent).not.toContain("▶");
    expect(link.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("link", { name: "Watch on TikTok" })).not.toBeInTheDocument();
  });

  it("an unknown video platform still gets a plain watch link", async () => {
    const row = await createCustomExercise({ name: "Video Row", video_url: "https://example.com/v.mp4" });
    await open(row.id);
    expect(await screen.findByRole("link", { name: "Watch the original video" })).toHaveAttribute("href", "https://example.com/v.mp4");
  });
});

describe("exercise detail page: secondary muscles", () => {
  it("shows the secondary muscles after the primary ones", async () => {
    await open("squat");
    await screen.findByRole("heading", { level: 1, name: "Barbell Squat" });
    const primary = screen.getByRole("group", { name: "Primary muscles" });
    expect(within(primary).getByText("Primary")).toHaveClass("w-18", "text-xs", "text-muted");
    expect(within(primary).getByText("Quads")).toHaveClass("chip-on");
    const group = screen.getByRole("group", { name: "Secondary muscles" });
    expect(within(group).getByText("Secondary")).toHaveClass("w-18", "text-xs", "text-muted");
    expect(within(group).getByText("Glutes")).toHaveClass("chip", "text-muted");
    expect(primary.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("does not show the equipment", async () => {
    await open("squat");
    await screen.findByRole("heading", { level: 1, name: "Barbell Squat" });
    expect(screen.queryByText("Barbell", { exact: true })).not.toBeInTheDocument();
  });

  it("shows nothing extra when there are none", async () => {
    const row = await createCustomExercise({ name: "Cable Kickback", muscle_groups: ["Glutes"] });
    await open(row.id);
    await screen.findByRole("heading", { level: 1, name: "Cable Kickback" });
    expect(within(screen.getByRole("group", { name: "Primary muscles" })).getByText("Glutes")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Secondary muscles" })).not.toBeInTheDocument();
    expect(screen.queryByText("Secondary")).not.toBeInTheDocument();
  });
});

describe("exercise detail page: progress", () => {
  /** One finished session of the exercise with the given [reps, weight] sets. */
  async function logSession(exerciseId: string, startedAt: string, sets: [number, number][]) {
    const w = `w-${startedAt}`;
    await db.workouts.add({ id: w, started_at: startedAt, ended_at: startedAt, notes: null, routine_id: null });
    await db.workout_exercises.add({ id: `${w}-e`, workout_id: w, exercise_id: exerciseId, position: 0 });
    await db.sets.bulkAdd(
      sets.map(([reps, weight], i) => ({ id: `${w}-s${i}`, workout_exercise_id: `${w}-e`, set_no: i + 1, reps, weight, is_warmup: false, rir: null, completed_at: startedAt })),
    );
  }
  const follows = (a: HTMLElement, b: HTMLElement) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  it("never logged: the note, and no View progress button", async () => {
    await open("squat");
    expect(await screen.findByText("You haven't logged this exercise yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "View progress" })).not.toBeInTheDocument();
  });

  it("no progress chart card on the page; Records, History, then View progress, with no delete button after it", async () => {
    const row = await createCustomExercise({ name: "Cable Kickback", muscle_groups: ["Glutes"] });
    await logSession(row.id, new Date(Date.now() - 7 * 864e5).toISOString(), [[10, 20]]);
    await open(row.id);
    const view = await screen.findByRole("button", { name: "View progress" });
    expect(view).toHaveClass("btn-ghost", "w-full", "mt-4");
    expect(view.querySelector("svg path")).toHaveAttribute("d", "M3 17l6-6 4 4 8-8M15 7h6v6");
    expect(screen.queryByText("Heaviest set over time")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Progress" })).not.toBeInTheDocument();
    const records = screen.getByRole("heading", { name: "Records" });
    const history = screen.getByRole("button", { name: /History/ });
    const tiktok = screen.queryByRole("link", { name: /Watch/ });
    if (tiktok) expect(follows(tiktok, records)).toBe(true);
    expect(follows(records, history)).toBe(true);
    expect(follows(history, view)).toBe(true);
    expect(screen.queryByRole("button", { name: "Delete exercise" })).not.toBeInTheDocument();
  });

  it("View progress opens the progress sheet on this page, and it closes again", async () => {
    await logSession("squat", new Date(Date.now() - 7 * 864e5).toISOString(), [[5, 100]]);
    await open("squat");
    fireEvent.click(await screen.findByRole("button", { name: "View progress" }));
    expect(await screen.findByRole("heading", { level: 2, name: "Barbell Squat — Progress" })).toBeInTheDocument();
    // The metric switch shows once the sessions are read.
    expect(await screen.findByRole("button", { name: "Est. Strength" })).toBeInTheDocument();
    expect(screen.getByRole("combobox")).toHaveValue("3m");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("heading", { level: 2, name: "Barbell Squat — Progress" })).not.toBeInTheDocument();
  });
});

describe("exercise detail page: your own photo or video", () => {
  const hero = (name = "Barbell Squat") => screen.getByRole("img", { name });
  const choosePhoto = async () => {
    const input = within(dialog()).getByLabelText("Photo file") as HTMLInputElement;
    await act(async () => fireEvent.change(input, { target: { files: [new File(["x"], "me.jpg", { type: "image/jpeg" })] } }));
    await within(dialog()).findByRole("img", { name: "Your photo" });
  };
  const save = async () => {
    await act(async () => fireEvent.click(within(dialog()).getByRole("button", { name: "Save" })));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  };

  it("an exercise with pictures has a small round camera button at the box's bottom right", async () => {
    await open("squat");
    const cam = await screen.findByRole("button", { name: "Change photo or video" });
    expect(cam).toHaveClass("absolute", "right-2", "bottom-2", "size-11", "rounded-full");
    expect(cam.parentElement).toContainElement(hero());
    expect(screen.queryByRole("button", { name: "Add photo or video" })).not.toBeInTheDocument();
  });

  it("without a picture, the camera button opens the sheet and TikTok is full width", async () => {
    const custom = await createCustomExercise({ name: "My thrust", muscle_groups: ["Glutes"] });
    await open(custom.id);
    const add = await screen.findByRole("button", { name: "Add photo or video" });
    const tiktok = screen.getByRole("link", { name: "Watch on TikTok" });
    expect(tiktok).toHaveTextContent("Watch on TikTok");
    expect(tiktok).toHaveClass("btn-ghost", "w-full", "mt-2");
    expect(tiktok.parentElement).not.toHaveClass("grid");
    expect(screen.queryByText("Add media")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change photo or video" })).not.toBeInTheDocument();
    fireEvent.click(add);
    expect(screen.getByRole("dialog", { name: "Add photo or video" })).toBeInTheDocument();
  });

  it("without a picture but with an original video, there is no TikTok link and the camera stays in the box", async () => {
    const row = await createCustomExercise({ name: "Video Press", video_url: "https://www.instagram.com/reel/xyz/" });
    await open(row.id);
    const watch = await screen.findByRole("link", { name: "Watch original Instagram video" });
    expect(watch).toHaveClass("btn-ghost", "w-full");
    const add = screen.getByRole("button", { name: "Add photo or video" });
    expect(add.parentElement).toContainElement(screen.getByRole("img", { name: "No photo of Video Press" }));
    expect(screen.queryByRole("link", { name: "Watch on TikTok" })).not.toBeInTheDocument();
  });

  it("with a picture, the TikTok button stays full width with its whole label", async () => {
    await open("squat");
    const tiktok = await screen.findByRole("link", { name: "Watch on TikTok" });
    expect(tiktok).toHaveTextContent("Watch on TikTok");
    expect(tiktok).toHaveClass("btn-ghost", "w-full", "mt-2");
  });

  it("opens the sheet: photo button, video link, the Instagram note, Save, Cancel and no remove yet", async () => {
    await open("squat");
    const cam = await screen.findByRole("button", { name: "Change photo or video" });
    cam.focus();
    fireEvent.click(cam);
    expect(screen.getByRole("dialog", { name: "Add photo or video" })).toHaveAttribute("aria-modal", "true");
    expect(within(dialog()).getByRole("button", { name: "Take or choose a photo" })).toHaveFocus();
    expect(within(dialog()).getByRole("textbox", { name: "Video link" })).toHaveAttribute("placeholder", "TikTok, Instagram or YouTube link");
    expect(within(dialog()).getByText("Instagram links give no picture, so add a photo as well.")).toBeInTheDocument();
    expect(within(dialog()).getByRole("button", { name: "Save" })).toBeDisabled();
    expect(within(dialog()).queryByRole("button", { name: /Remove/ })).not.toBeInTheDocument();
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(cam).toHaveFocus();
    expect(await db.exercise_media.count()).toBe(0);
  });

  it("a chosen photo is shrunk, saved, queued for sync and shown; removing brings the original pictures back", async () => {
    await open("squat");
    fireEvent.click(await screen.findByRole("button", { name: "Change photo or video" }));
    await choosePhoto();
    expect(shrinkPhoto).toHaveBeenCalledTimes(1);
    await save();
    await waitFor(() => expect(hero()).toHaveAttribute("src", PHOTO));
    expect((await db.exercise_media.get("squat"))?.photo).toBe(PHOTO);
    expect((await db.outbox.toArray()).map((o) => o.table)).toEqual(["exercise_media"]);
    expect(fetchLinkThumbnail).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Change photo or video" }));
    const remove = within(dialog()).getByRole("button", { name: "Remove photo and video" });
    expect(remove).toHaveClass("text-bad");
    await act(async () => fireEvent.click(remove));
    // Both original frames are back (they flip, so either may be the one announced).
    await waitFor(() => expect(document.querySelector(`img[src="${PHOTO}"]`)).toBeNull());
    expect(SQUAT.image_urls.every((u) => document.querySelector(`img[src="${u}"]`))).toBe(true);
    expect(await db.exercise_media.get("squat")).toMatchObject({ photo: null, thumbnail_url: null, video_url: null });
  });

  it("a photo that cannot be read shows a message and keeps Save off", async () => {
    shrinkPhoto.mockRejectedValueOnce(new Error("bad"));
    await open("squat");
    fireEvent.click(await screen.findByRole("button", { name: "Change photo or video" }));
    const input = within(dialog()).getByLabelText("Photo file");
    await act(async () => fireEvent.change(input, { target: { files: [new File(["x"], "x.heic")] } }));
    expect(await within(dialog()).findByRole("alert")).toHaveTextContent("That photo could not be used");
    expect(within(dialog()).getByRole("button", { name: "Save" })).toBeDisabled();
  });

  for (const [platform, link] of [
    ["TikTok", "https://www.tiktok.com/@coach/video/123"],
    ["YouTube", "https://www.youtube.com/shorts/abc"],
  ] as const) {
    it(`a ${platform} link fills the picture from its cover and drives the watch button`, async () => {
      const custom = await createCustomExercise({ name: "My thrust", muscle_groups: ["Glutes"] });
      await open(custom.id);
      fireEvent.click(await screen.findByRole("button", { name: "Add photo or video" }));
      fireEvent.change(within(dialog()).getByRole("textbox", { name: "Video link" }), { target: { value: ` ${link} ` } });
      await save();
      expect(fetchLinkThumbnail).toHaveBeenCalledWith(link);
      await waitFor(() => expect(hero("My thrust")).toHaveAttribute("src", COVER));
      expect(screen.getByRole("link", { name: `Watch original ${platform} video` })).toHaveAttribute("href", link);
      expect(screen.getByRole("button", { name: "Change photo or video" })).toBeInTheDocument();
    });
  }

  it("an Instagram link gives no picture but drives the watch button; a photo added with it wins", async () => {
    const insta = "https://www.instagram.com/reel/xyz/";
    const custom = await createCustomExercise({ name: "My thrust", muscle_groups: ["Glutes"] });
    await open(custom.id);
    fireEvent.click(await screen.findByRole("button", { name: "Add photo or video" }));
    fireEvent.change(within(dialog()).getByRole("textbox", { name: "Video link" }), { target: { value: insta } });
    await save();
    expect(await screen.findByRole("link", { name: "Watch original Instagram video" })).toHaveAttribute("href", insta);
    expect(screen.getByRole("img", { name: "No photo of My thrust" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Add photo or video" }));
    expect(within(dialog()).getByRole("textbox", { name: "Video link" })).toHaveValue(insta);
    await choosePhoto();
    await save();
    await waitFor(() => expect(hero("My thrust")).toHaveAttribute("src", PHOTO));
    expect(screen.getByRole("link", { name: "Watch original Instagram video" })).toBeInTheDocument();
  });

  it("only allows safe web links", async () => {
    await open("squat");
    fireEvent.click(await screen.findByRole("button", { name: "Change photo or video" }));
    fireEvent.change(within(dialog()).getByRole("textbox", { name: "Video link" }), { target: { value: "javascript:alert(1)" } });
    expect(within(dialog()).getByText("Paste the full link, starting with https://")).toBeInTheDocument();
    expect(within(dialog()).getByRole("button", { name: "Save" })).toBeDisabled();
  });

  for (const [what, link] of [
    ["credentials", "https://user:pw@www.tiktok.com/@coach/video/123"],
    ["over 2048 characters", `https://www.youtube.com/watch?v=${"a".repeat(2048)}`],
  ] as const) {
    it(`a web link with ${what} shows the link error and keeps the saved picture and link`, async () => {
      const saved = { exercise_id: "squat", photo: null, thumbnail_url: COVER, video_url: "https://www.tiktok.com/@coach/video/1", updated_at: "2026-12-01T10:00:00.000Z" };
      await db.exercise_media.put(saved);
      await open("squat");
      fireEvent.click(await screen.findByRole("button", { name: "Change photo or video" }));
      fireEvent.change(within(dialog()).getByRole("textbox", { name: "Video link" }), { target: { value: link } });
      expect(within(dialog()).getByText("Paste the full link, starting with https://")).toBeInTheDocument();
      expect(within(dialog()).getByRole("button", { name: "Save" })).toBeDisabled();
      expect(await db.exercise_media.get("squat")).toEqual(saved);
    });
  }

  it("a failed save shows a message in the sheet and keeps it open", async () => {
    await open("squat");
    fireEvent.click(await screen.findByRole("button", { name: "Change photo or video" }));
    fireEvent.change(within(dialog()).getByRole("textbox", { name: "Video link" }), { target: { value: "https://www.tiktok.com/@coach/video/123" } });
    const put = vi.spyOn(db.exercise_media, "put").mockRejectedValueOnce(new Error("quota"));
    await act(async () => fireEvent.click(within(dialog()).getByRole("button", { name: "Save" })));
    expect(await within(dialog()).findByRole("alert")).toHaveTextContent("Could not save. Try again.");
    expect(within(dialog()).getByRole("button", { name: "Save" })).toBeEnabled();
    put.mockRestore();
    expect(await db.exercise_media.count()).toBe(0);
  });

  it("Remove ignores a second tap while it runs and shows a message when it fails", async () => {
    await db.exercise_media.put({ exercise_id: "squat", photo: PHOTO, thumbnail_url: null, video_url: null, updated_at: "2026-12-01T10:00:00.000Z" });
    await open("squat");
    // The saved picture loads after the first render; the sheet only offers Remove once it has.
    await waitFor(() => expect(hero()).toHaveAttribute("src", PHOTO));
    fireEvent.click(screen.getByRole("button", { name: "Change photo or video" }));
    let fail: (e: Error) => void = () => {};
    removeMedia.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    const remove = within(dialog()).getByRole("button", { name: "Remove photo and video" });
    await act(async () => {
      fireEvent.click(remove);
    });
    expect(remove).toBeDisabled();
    expect(remove).toHaveTextContent("Removing…");
    await act(async () => {
      fireEvent.click(remove);
    });
    expect(removeMedia).toHaveBeenCalledTimes(1);
    await act(async () => fail(new Error("quota")));
    expect(await within(dialog()).findByRole("alert")).toHaveTextContent("Could not remove. Try again.");
    expect(within(dialog()).getByRole("button", { name: "Remove photo and video" })).toBeEnabled();
    expect((await db.exercise_media.get("squat"))?.photo).toBe(PHOTO);
  });

  it("shows a picture that arrived from another device (sync writes the table)", async () => {
    await open("squat");
    await screen.findByRole("heading", { level: 1, name: "Barbell Squat" });
    await act(async () => {
      await db.exercise_media.put({ exercise_id: "squat", photo: PHOTO, thumbnail_url: null, video_url: null, updated_at: "2026-12-01T10:00:00.000Z" });
    });
    await waitFor(() => expect(hero()).toHaveAttribute("src", PHOTO));
  });
});
