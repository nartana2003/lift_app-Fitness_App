import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../offline/db";
import { tiktokUrl } from "../muscles";
import { createCustomExercise, deleteCustomExercise, ensureCustomExercise, isCustomId, updateCustomExercise } from "../customExercises";

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("custom exercise ids", () => {
  it("recognises the custom- prefix only", () => {
    expect(isCustomId("custom-123")).toBe(true);
    expect(isCustomId("Barbell_Bench_Press")).toBe(false);
    expect(isCustomId("my-custom-lift")).toBe(false);
  });
});

describe("creating custom exercises", () => {
  it("fills defaults and trims the name", async () => {
    const row = await createCustomExercise({ name: "  Landmine press " });
    expect(isCustomId(row.id)).toBe(true);
    expect(row).toMatchObject({
      name: "Landmine press",
      muscle_groups: [],
      secondary_groups: [],
      equipment: "Other",
      category: "strength",
      mechanic: null,
      force: null,
      level: "beginner",
      instructions: [],
      image_urls: [],
      custom: true,
      tiktok_url: tiktokUrl("Landmine press"),
    });
    expect(await db.custom_exercises.get(row.id)).toEqual(row);
  });

  it("keeps the details the user gave", async () => {
    const row = await createCustomExercise({
      name: "Cable fly",
      muscle_groups: ["Chest"],
      equipment: "Machine/Cable",
      video_url: "https://example.com/v",
      instructions: ["Squeeze at the top"],
    });
    expect(row.muscle_groups).toEqual(["Chest"]);
    expect(row.equipment).toBe("Machine/Cable");
    expect(row.video_url).toBe("https://example.com/v");
    expect(row.instructions).toEqual(["Squeeze at the top"]);
  });

  it("keeps the type and the secondary muscles", async () => {
    const row = await createCustomExercise({ name: "Rowing machine", category: "cardio", muscle_groups: ["Back"], secondary_groups: ["Biceps"] });
    expect(row).toMatchObject({ category: "cardio", muscle_groups: ["Back"], secondary_groups: ["Biceps"] });
    expect(await db.custom_exercises.get(row.id)).toMatchObject({ category: "cardio", secondary_groups: ["Biceps"] });
    const [queued] = await db.outbox.toArray();
    expect(queued.row).toMatchObject({ id: row.id, category: "cardio", secondary_groups: ["Biceps"] });
  });

  it("updateCustomExercise saves new details over the same id and queues them", async () => {
    const row = await createCustomExercise({ name: "Curl", muscle_groups: ["Biceps"] });
    const next = await updateCustomExercise(row.id, { name: " Renamed curl ", category: "cardio", muscle_groups: ["Forearms"], equipment: "Dumbbell" });
    expect(next).toMatchObject({ id: row.id, name: "Renamed curl", category: "cardio", muscle_groups: ["Forearms"], equipment: "Dumbbell", tiktok_url: tiktokUrl("Renamed curl") });
    expect(await db.custom_exercises.count()).toBe(1);
    expect(await db.custom_exercises.get(row.id)).toEqual(next);
    const queued = await db.outbox.orderBy("seq").toArray();
    expect(queued.map((o) => [o.op, o.row.id, o.row.name])).toEqual([
      ["upsert", row.id, "Curl"],
      ["upsert", row.id, "Renamed curl"],
    ]);
  });

  it("updateCustomExercise keeps what the caller leaves out (instructions, mechanic, force, level)", async () => {
    const row = await createCustomExercise({ name: "Curl", instructions: ["Squeeze"] });
    await db.custom_exercises.update(row.id, { mechanic: "isolation", force: "pull", level: "expert" });
    const next = await updateCustomExercise(row.id, { name: "Curl 2" });
    expect(next).toMatchObject({ name: "Curl 2", instructions: ["Squeeze"], mechanic: "isolation", force: "pull", level: "expert" });
    expect((await updateCustomExercise(row.id, { name: "Curl 3", instructions: [] }))!.instructions).toEqual([]);
  });

  it("updateCustomExercise does nothing for a missing exercise or a catalogue id", async () => {
    const row = await createCustomExercise({ name: "Gone" });
    await deleteCustomExercise(row.id);
    const before = await db.outbox.count();
    expect(await updateCustomExercise(row.id, { name: "Back again" })).toBeNull();
    expect(await updateCustomExercise("Barbell_Squat", { name: "Mine now" })).toBeNull();
    expect(await db.custom_exercises.count()).toBe(0);
    expect(await db.outbox.count()).toBe(before);
  });

  it("gives every exercise its own id", async () => {
    const a = await createCustomExercise({ name: "A" });
    const b = await createCustomExercise({ name: "A" });
    expect(a.id).not.toBe(b.id);
  });

  it("queues an upsert to the shared exercises table without the local-only marker", async () => {
    const row = await createCustomExercise({ name: "Sissy squat" });
    const outbox = await db.outbox.orderBy("seq").toArray();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ table: "exercises", op: "upsert", row: { id: row.id, name: "Sissy squat" } });
    expect(outbox[0].row).not.toHaveProperty("custom");
    expect((await db.custom_exercises.get(row.id))!.custom).toBe(true);
  });
});

describe("finding or creating", () => {
  it("reuses an existing exercise matched by name, ignoring case and outer spaces", async () => {
    const original = await createCustomExercise({ name: "Jefferson curl" });
    const found = await ensureCustomExercise("  jefferson CURL ");
    expect(found.id).toBe(original.id);
    expect(await db.custom_exercises.count()).toBe(1);
  });

  it("creates one with the extra details when none matches", async () => {
    const made = await ensureCustomExercise("Nordic curl", { muscle_groups: ["Hamstrings"] });
    expect(made.name).toBe("Nordic curl");
    expect(made.muscle_groups).toEqual(["Hamstrings"]);
    expect(await db.custom_exercises.count()).toBe(1);
  });
});

describe("deleting", () => {
  it("removes the exercise locally", async () => {
    const keep = await createCustomExercise({ name: "Keep" });
    const row = await createCustomExercise({ name: "Temp" });
    await deleteCustomExercise(row.id);
    expect(await db.custom_exercises.get(row.id)).toBeUndefined();
    expect(await db.custom_exercises.get(keep.id)).toEqual(keep);
  });

  it("queues a remote delete", async () => {
    const row = await createCustomExercise({ name: "Temp" });
    await deleteCustomExercise(row.id);
    const queued = await db.outbox.toArray();
    expect(queued.some((q) => q.table === "exercises" && q.op === "delete" && q.row.id === row.id)).toBe(true);
  });
});

describe("thumbnail", () => {
  it("becomes the exercise picture", async () => {
    const row = await createCustomExercise({ name: "Clip", thumbnail_url: "https://img.example.com/t.jpg" });
    expect(row.image_urls).toEqual(["https://img.example.com/t.jpg"]);
  });
});
