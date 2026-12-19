import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../db";
import { DEAD_KEY, DISMISSED_KEY, nothingUnsent, PHOTOS_DELETED_KEY, PHOTOS_SYNCED_KEY } from "../owner";
import { photoSignature } from "../remote";

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

const photo = () => ({ id: "p1", taken_at: "2026-01-01", pose: null, blob: new Blob(["abc"], { type: "image/jpeg" }) });

describe("nothingUnsent", () => {
  it("is true on an empty device", async () => {
    expect(await nothingUnsent()).toBe(true);
  });

  it("is false with an item in the outbox", async () => {
    await db.outbox.add({ table: "measurements", op: "upsert", row: { id: "m1" }, created_at: 1 } as never);
    expect(await nothingUnsent()).toBe(false);
  });

  it("is false with a dead-lettered item and an empty outbox", async () => {
    await db.meta.put({ key: DEAD_KEY, value: [{ table: "measurements", op: "upsert", row: { id: "m1" } }] });
    expect(await nothingUnsent()).toBe(false);
  });

  it("is false with a dismissed dead letter", async () => {
    await db.meta.put({ key: DISMISSED_KEY, value: ["m1"] });
    expect(await nothingUnsent()).toBe(false);
  });

  it("is false with a photo delete not yet sent", async () => {
    await db.meta.put({ key: PHOTOS_DELETED_KEY, value: ["p9"] });
    expect(await nothingUnsent()).toBe(false);
  });

  it("is false with a photo that is not backed up, true once it is", async () => {
    const p = photo();
    await db.photos.put(p);
    expect(await nothingUnsent()).toBe(false);
    await db.meta.put({ key: PHOTOS_SYNCED_KEY, value: { p1: photoSignature(p) } });
    expect(await nothingUnsent()).toBe(true);
  });

  it("ignores empty lists", async () => {
    await db.meta.bulkPut([
      { key: DEAD_KEY, value: [] },
      { key: DISMISSED_KEY, value: [] },
      { key: PHOTOS_DELETED_KEY, value: [] },
    ]);
    expect(await nothingUnsent()).toBe(true);
  });
});
