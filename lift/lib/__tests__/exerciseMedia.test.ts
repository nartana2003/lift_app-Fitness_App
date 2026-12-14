import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../offline/db";
import { fitPhoto, PHOTO_STEPS, removeExerciseMedia, saveExerciseMedia, scaledSize, shrinkPhoto } from "../exerciseMedia";
import { MAX_MEDIA_IMAGE } from "../offline/remote";

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const COVER = "https://p16.tiktokcdn.com/cover.jpg";
const TIKTOK = "https://www.tiktok.com/@coach/video/123";
const YOUTUBE = "https://www.youtube.com/shorts/abc";
const INSTAGRAM = "https://www.instagram.com/reel/xyz/";

const queued = async () => (await db.outbox.orderBy("seq").toArray()).map((o) => ({ table: o.table, op: o.op, row: o.row }));

describe("saveExerciseMedia", () => {
  it("saves a photo in its own table and queues it for sync", async () => {
    const fetchThumb = vi.fn(async () => COVER);
    await saveExerciseMedia("squat", { photo: PHOTO, video_url: null }, fetchThumb);
    const row = (await db.exercise_media.get("squat"))!;
    expect(row).toMatchObject({ exercise_id: "squat", photo: PHOTO, thumbnail_url: null, video_url: null });
    expect(Number.isNaN(Date.parse(row.updated_at))).toBe(false);
    expect(await queued()).toEqual([{ table: "exercise_media", op: "upsert", row }]);
    expect(fetchThumb).not.toHaveBeenCalled();
  });

  for (const [platform, link] of [
    ["TikTok", TIKTOK],
    ["YouTube", YOUTUBE],
  ] as const) {
    it(`a ${platform} link with no photo fills the picture from the post's cover`, async () => {
      const fetchThumb = vi.fn(async () => COVER);
      await saveExerciseMedia("squat", { photo: null, video_url: link }, fetchThumb);
      expect(fetchThumb).toHaveBeenCalledWith(link);
      expect(await db.exercise_media.get("squat")).toMatchObject({ photo: null, thumbnail_url: COVER, video_url: link });
    });
  }

  it("an Instagram link (no cover) keeps the link and no picture", async () => {
    await saveExerciseMedia("squat", { photo: null, video_url: INSTAGRAM }, async () => null);
    expect(await db.exercise_media.get("squat")).toMatchObject({ photo: null, thumbnail_url: null, video_url: INSTAGRAM });
  });

  it("a photo always wins: no cover is fetched when there is one", async () => {
    const fetchThumb = vi.fn(async () => COVER);
    await saveExerciseMedia("squat", { photo: PHOTO, video_url: TIKTOK }, fetchThumb);
    expect(fetchThumb).not.toHaveBeenCalled();
    expect(await db.exercise_media.get("squat")).toMatchObject({ photo: PHOTO, video_url: TIKTOK });
  });

  it("keeps the cover while the link stays the same, and fetches again for a new link", async () => {
    const fetchThumb = vi.fn(async (url: string) => (url === TIKTOK ? COVER : "https://i.ytimg.com/vi/abc/hq.jpg"));
    await saveExerciseMedia("squat", { photo: null, video_url: TIKTOK }, fetchThumb);
    await saveExerciseMedia("squat", { photo: null, video_url: TIKTOK }, fetchThumb);
    expect(fetchThumb).toHaveBeenCalledTimes(1);
    await saveExerciseMedia("squat", { photo: null, video_url: YOUTUBE }, fetchThumb);
    expect((await db.exercise_media.get("squat"))?.thumbnail_url).toBe("https://i.ytimg.com/vi/abc/hq.jpg");
  });

  it("a failed cover lookup still saves the link", async () => {
    await saveExerciseMedia("squat", { photo: null, video_url: TIKTOK }, async () => {
      throw new Error("offline");
    });
    expect(await db.exercise_media.get("squat")).toMatchObject({ thumbnail_url: null, video_url: TIKTOK });
  });

  it("stores an unsafe cover as null", async () => {
    await saveExerciseMedia("bench", { photo: null, video_url: TIKTOK }, async () => "http://insecure.test/a.jpg");
    expect((await db.exercise_media.get("bench"))?.thumbnail_url).toBeNull();
  });

  // A link the sheet accepted but the stored-row check rejects used to save as a removal.
  for (const [what, draft] of [
    ["a javascript: link", { photo: null, video_url: "javascript:alert(1)" }],
    ["a link with credentials", { photo: null, video_url: "https://user:pw@www.tiktok.com/@coach/video/1" }],
    ["a link over 2048 characters", { photo: null, video_url: `https://www.youtube.com/watch?v=${"a".repeat(2048)}` }],
    ["another kind of data URL", { photo: "data:text/html;base64,PHNjcmlwdD4=", video_url: null }],
    ["a bad link beside a good photo", { photo: PHOTO, video_url: "https://user:pw@x.test/v" }],
  ] as const) {
    it(`rejects ${what} and writes nothing: the saved picture and link stay`, async () => {
      await saveExerciseMedia("squat", { photo: null, video_url: TIKTOK }, async () => COVER);
      const before = await db.exercise_media.get("squat");
      const fetchThumb = vi.fn(async () => COVER);
      await expect(saveExerciseMedia("squat", draft, fetchThumb)).rejects.toThrow();
      expect(await db.exercise_media.get("squat")).toEqual(before);
      expect(await db.outbox.count()).toBe(1);
      expect(fetchThumb).not.toHaveBeenCalled();
    });
  }

  it("an empty or blank link with no photo is still a plain save of nothing", async () => {
    await saveExerciseMedia("squat", { photo: null, video_url: "   " }, async () => COVER);
    expect(await db.exercise_media.get("squat")).toMatchObject({ photo: null, thumbnail_url: null, video_url: null });
  });

  it("a change made here beats a row from a device whose clock runs ahead", async () => {
    const future = new Date(Date.now() + 3600_000).toISOString();
    await db.exercise_media.put({ exercise_id: "squat", photo: PHOTO, thumbnail_url: null, video_url: null, updated_at: future });
    await removeExerciseMedia("squat");
    expect(Date.parse((await db.exercise_media.get("squat"))!.updated_at)).toBe(Date.parse(future) + 1);
  });
});

describe("removeExerciseMedia", () => {
  it("keeps a row with nothing in it and queues it, so the removal reaches other devices", async () => {
    await saveExerciseMedia("custom-abc", { photo: PHOTO, video_url: TIKTOK }, async () => null);
    await removeExerciseMedia("custom-abc");
    expect(await db.exercise_media.get("custom-abc")).toMatchObject({ photo: null, thumbnail_url: null, video_url: null });
    const out = await queued();
    expect(out.map((o) => o.row.photo)).toEqual([PHOTO, null]);
    expect(Date.parse(out[1].row.updated_at as string)).toBeGreaterThan(Date.parse(out[0].row.updated_at as string));
  });
});

describe("scaledSize", () => {
  it("shrinks the longest side to the limit and keeps the shape", () => {
    expect(scaledSize(4000, 3000, 1024)).toEqual({ width: 1024, height: 768 });
    expect(scaledSize(3000, 4000, 800)).toEqual({ width: 600, height: 800 });
  });
  it("never enlarges a small photo and never returns 0", () => {
    expect(scaledSize(300, 200, 1024)).toEqual({ width: 300, height: 200 });
    expect(scaledSize(5000, 1, 320)).toEqual({ width: 320, height: 1 });
    expect(scaledSize(0, 0, 320)).toEqual({ width: 1, height: 1 });
  });
});

describe("fitPhoto", () => {
  const sized = (n: number) => `data:image/jpeg;base64,${"A".repeat(n)}`;

  it("returns the first encoding within the cap", async () => {
    const encode = vi.fn(async () => sized(1000));
    expect(await fitPhoto(encode)).toBe(sized(1000));
    expect(encode).toHaveBeenCalledWith(...PHOTO_STEPS[0]);
    expect(encode).toHaveBeenCalledTimes(1);
  });

  it("steps down in size and quality until the photo fits", async () => {
    const lengths = [MAX_MEDIA_IMAGE + 10, MAX_MEDIA_IMAGE + 1, 250_000];
    const encode = vi.fn(async () => sized(lengths.shift()!));
    const out = await fitPhoto(encode);
    expect(out.length).toBeLessThanOrEqual(MAX_MEDIA_IMAGE);
    expect(encode.mock.calls).toEqual([PHOTO_STEPS[0], PHOTO_STEPS[1], PHOTO_STEPS[2]]);
  });

  it("throws when even the smallest is too big, or the encoder gives no image", async () => {
    await expect(fitPhoto(async () => sized(MAX_MEDIA_IMAGE + 1))).rejects.toThrow();
    // A browser that cannot encode returns "data:," for every attempt.
    await expect(fitPhoto(async () => "data:,")).rejects.toThrow();
  });

  it("every step is smaller or lower quality than the one before", () => {
    for (let i = 1; i < PHOTO_STEPS.length; i++) {
      expect(PHOTO_STEPS[i][0]).toBeLessThanOrEqual(PHOTO_STEPS[i - 1][0]);
      expect(PHOTO_STEPS[i][1]).toBeLessThanOrEqual(PHOTO_STEPS[i - 1][1]);
    }
  });
});

describe("shrinkPhoto", () => {
  it("draws the photo smaller on a canvas until it fits, then frees the bitmap", async () => {
    const close = vi.fn();
    const drawImage = vi.fn();
    const sizes: [number, number, number][] = [];
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage }),
      toDataURL: (_type: string, quality: number) => {
        sizes.push([canvas.width, canvas.height, quality]);
        // Too big at the first size, fits at the second.
        return `data:image/jpeg;base64,${"A".repeat(sizes.length === 1 ? MAX_MEDIA_IMAGE : 100)}`;
      },
    };
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 4000, height: 3000, close })));
    vi.stubGlobal("document", { createElement: () => canvas });
    try {
      const out = await shrinkPhoto(new Blob(["x"], { type: "image/jpeg" }));
      expect(out.length).toBeLessThanOrEqual(MAX_MEDIA_IMAGE);
      expect(sizes).toEqual([
        [1024, 768, 0.8],
        [800, 600, 0.75],
      ]);
      expect(drawImage).toHaveBeenLastCalledWith(expect.anything(), 0, 0, 800, 600);
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("frees the bitmap when the photo can never fit", async () => {
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 10, height: 10, close })));
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({ drawImage() {} }), toDataURL: () => "data:," }) });
    try {
      await expect(shrinkPhoto(new Blob(["x"]))).rejects.toThrow();
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
