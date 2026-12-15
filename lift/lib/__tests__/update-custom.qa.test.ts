import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../offline/db";
import { createCustomExercise, updateCustomExercise } from "../customExercises";
import { saveExerciseMedia } from "../exerciseMedia";

beforeEach(async () => { await Promise.all(db.tables.map((t) => t.clear())); });
const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";

describe("updateCustomExercise", () => {
  it("keeps user photo row and same id; queues upsert with full row without custom", async () => {
    const a = await createCustomExercise({ name: "X", secondary_groups: ["Abs/Core"], video_url: "https://youtu.be/abc", thumbnail_url: "https://i.ytimg.com/a.jpg" });
    await saveExerciseMedia(a.id, { photo: PHOTO, video_url: null }, async () => null);
    const b = await updateCustomExercise(a.id, { name: "X2", secondary_groups: ["Glutes"], video_url: "https://youtu.be/abc", thumbnail_url: "https://i.ytimg.com/a.jpg" });
    expect(b!.id).toBe(a.id);
    expect((await db.exercise_media.get(a.id))?.photo).toBe(PHOTO);
    const q = (await db.outbox.toArray()).filter((o) => o.table === "exercises");
    expect(q).toHaveLength(2);
    expect(q[1].row).toMatchObject({ id: a.id, name: "X2", secondary_groups: ["Glutes"], video_url: "https://youtu.be/abc" });
    expect("custom" in q[1].row).toBe(false);
  });
  it("update with link removed clears video and thumbnail (intended)", async () => {
    const a = await createCustomExercise({ name: "X", video_url: "https://youtu.be/abc", thumbnail_url: "https://i.ytimg.com/a.jpg" });
    const b = await updateCustomExercise(a.id, { name: "X" });
    expect(b!.video_url).toBeUndefined();
    expect(b!.image_urls).toEqual([]);
  });
  it("update of a missing id (deleted meanwhile) does not silently resurrect", async () => {
    const a = await createCustomExercise({ name: "X" });
    await db.custom_exercises.delete(a.id);
    await updateCustomExercise(a.id, { name: "X" });
    expect(await db.custom_exercises.get(a.id)).toBeUndefined();
  });
  it("update of a catalogue id must not create a custom row", async () => {
    await updateCustomExercise("bench-press", { name: "Hijack" });
    expect(await db.custom_exercises.count()).toBe(0);
  });
  it("update preserves instructions of an existing exercise when none given", async () => {
    const a = await createCustomExercise({ name: "X", instructions: ["step"] });
    const b = await updateCustomExercise(a.id, { name: "X" });
    expect(b!.instructions).toEqual(["step"]);
  });
});
