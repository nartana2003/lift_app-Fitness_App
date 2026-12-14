import { describe, expect, it } from "vitest";
import {
  cleanMediaPhoto,
  cleanMediaThumbnail,
  cleanMediaVideo,
  hasMedia,
  isPerExercise,
  MAX_MEDIA_IMAGE,
  mediaFromRemote,
  mediaMap,
  obsoleteDeadLetters,
  toRemoteRow,
} from "../remote";
import { applyMedia, applyRenames, type Exercise } from "../../exercises";

const UID = "11111111-1111-4111-8111-111111111111";
const AT = "2026-12-01T10:00:00.000Z";
const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const COVER = "https://p16.tiktokcdn.com/cover.jpg";
const TIKTOK = "https://www.tiktok.com/@coach/video/123";
const row = (fields: Partial<Record<"photo" | "thumbnail_url" | "video_url", string | null>> = {}, exercise_id = "squat") => ({
  exercise_id,
  photo: null,
  thumbnail_url: null,
  video_url: null,
  updated_at: AT,
  ...fields,
});

describe("cleanMediaPhoto", () => {
  it("accepts a jpeg, png or webp data URL within the cap", () => {
    expect(cleanMediaPhoto(PHOTO)).toBe(PHOTO);
    expect(cleanMediaPhoto("data:image/png;base64,iVBORw0KGgo=")).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(cleanMediaPhoto("data:image/webp;base64,UklGRg==")).toBe("data:image/webp;base64,UklGRg==");
  });
  it("rejects anything else: links, other types, svg, broken base64, too big, not text", () => {
    for (const v of [
      COVER,
      "data:text/html;base64,PHNjcmlwdD4=",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "data:image/jpeg;base64,<script>",
      `data:image/jpeg;base64,${"A".repeat(MAX_MEDIA_IMAGE)}`,
      "",
      null,
      42,
    ]) {
      expect(cleanMediaPhoto(v)).toBeNull();
    }
  });
});

describe("cleanMediaThumbnail", () => {
  it("accepts an https link or a small image data URL", () => {
    expect(cleanMediaThumbnail(COVER)).toBe(COVER);
    expect(cleanMediaThumbnail(PHOTO)).toBe(PHOTO);
  });
  it("rejects http, credentials, script links and junk", () => {
    for (const v of ["http://p16.tiktokcdn.com/a.jpg", "https://u:p@x.test/a.jpg", "javascript:alert(1)", "not a link", null]) {
      expect(cleanMediaThumbnail(v)).toBeNull();
    }
  });
});

describe("cleanMediaVideo", () => {
  it("accepts http(s) links, trimmed", () => {
    expect(cleanMediaVideo(` ${TIKTOK} `)).toBe(TIKTOK);
    expect(cleanMediaVideo("https://www.instagram.com/reel/xyz/")).toBe("https://www.instagram.com/reel/xyz/");
    expect(cleanMediaVideo("http://example.com/v")).toBe("http://example.com/v");
  });
  it("rejects other schemes, credentials, spaces inside, overlong links and junk", () => {
    for (const v of [
      "javascript:alert(1)",
      "data:text/html,hi",
      "ftp://x.test/v",
      "https://u:p@x.test/v",
      "https://x.test/a b",
      `https://x.test/${"a".repeat(2100)}`,
      "tiktok.com/@a/video/1",
      "",
      null,
    ]) {
      expect(cleanMediaVideo(v)).toBeNull();
    }
  });
});

describe("exercise_media on the wire", () => {
  it("sends only its own columns, owned by the user", () => {
    expect(toRemoteRow("exercise_media", { ...row({ photo: PHOTO, video_url: TIKTOK }), extra: 1 }, UID)).toEqual({
      user_id: UID,
      exercise_id: "squat",
      photo: PHOTO,
      thumbnail_url: null,
      video_url: TIKTOK,
      updated_at: AT,
    });
  });
  it("sends a removal as explicit nulls and unsafe values as null", () => {
    expect(toRemoteRow("exercise_media", row(), UID)).toMatchObject({ photo: null, thumbnail_url: null, video_url: null });
    expect(toRemoteRow("exercise_media", { ...row(), photo: "x", thumbnail_url: "javascript:1", video_url: "javascript:1" }, UID)).toMatchObject({
      photo: null,
      thumbnail_url: null,
      video_url: null,
    });
  });
});

describe("mediaFromRemote", () => {
  it("maps a server row, normalising the time to ISO", () => {
    expect(mediaFromRemote({ ...row({ photo: PHOTO, thumbnail_url: COVER, video_url: TIKTOK }), updated_at: "2026-12-01T10:00:00+00:00", user_id: UID })).toEqual(
      row({ photo: PHOTO, thumbnail_url: COVER, video_url: TIKTOK }),
    );
  });
  it("keeps a removal, drops unsafe fields, and skips rows with no id or time", () => {
    expect(mediaFromRemote(row())).toEqual(row());
    expect(mediaFromRemote({ ...row(), photo: COVER, video_url: "javascript:1" })).toEqual(row());
    expect(mediaFromRemote({ ...row(), exercise_id: null })).toBeNull();
    expect(mediaFromRemote({ ...row(), updated_at: "junk" })).toBeNull();
  });
});

describe("hasMedia", () => {
  it("is true when anything is set, false for a removal or no row", () => {
    expect(hasMedia(row({ video_url: TIKTOK }))).toBe(true);
    expect(hasMedia(row({ thumbnail_url: COVER }))).toBe(true);
    expect(hasMedia(row())).toBe(false);
    expect(hasMedia(undefined)).toBe(false);
  });
});

describe("mediaMap", () => {
  it("the photo wins over the cover; removals are left out", () => {
    expect(
      mediaMap([
        row({ photo: PHOTO, thumbnail_url: COVER, video_url: TIKTOK }, "a"),
        row({ thumbnail_url: COVER, video_url: TIKTOK }, "b"),
        row({ video_url: "https://www.instagram.com/reel/xyz/" }, "c"),
        row({}, "d"),
      ]),
    ).toEqual({
      a: { image: PHOTO, video_url: TIKTOK },
      b: { image: COVER, video_url: TIKTOK },
      c: { image: null, video_url: "https://www.instagram.com/reel/xyz/" },
    });
  });
  it("ignores unsafe values in the local store", () => {
    expect(mediaMap([{ ...row(), photo: "javascript:1", video_url: "javascript:1" }])).toEqual({});
  });
});

describe("applyMedia", () => {
  const ex = (id: string, extra: Partial<Exercise> = {}): Exercise => ({
    id,
    name: id,
    muscle_groups: ["Chest"],
    secondary_groups: [],
    equipment: "Barbell",
    category: "strength",
    mechanic: null,
    force: null,
    level: "beginner",
    instructions: [],
    image_urls: [`https://img.test/${id}/0.jpg`, `https://img.test/${id}/1.jpg`],
    tiktok_url: "",
    ...extra,
  });

  it("replaces the pictures and the video link, leaving other exercises alone", () => {
    const list = [ex("a"), ex("b"), ex("c", { video_url: "https://www.youtube.com/watch?v=orig" })];
    const out = applyMedia(list, { a: { image: PHOTO, video_url: TIKTOK }, c: { image: null, video_url: TIKTOK } });
    expect(out[0]).toMatchObject({ image_urls: [PHOTO], video_url: TIKTOK });
    expect(out[1]).toBe(list[1]);
    expect(out[2].image_urls).toEqual(list[2].image_urls);
    expect(out[2].video_url).toBe(TIKTOK);
  });

  it("with no entry the original pictures and video come back, and the input is never changed", () => {
    const list = [ex("a", { video_url: "https://www.youtube.com/watch?v=orig" })];
    expect(applyMedia(list, {})).toEqual(list);
    applyMedia(list, { a: { image: PHOTO, video_url: TIKTOK } });
    expect(list[0].image_urls).toHaveLength(2);
  });

  it("works on a renamed exercise (both apply)", () => {
    const out = applyMedia(applyRenames([ex("a")], { a: "My A" }), { a: { image: PHOTO, video_url: null } });
    expect(out[0]).toMatchObject({ name: "My A", original_name: "a", image_urls: [PHOTO] });
  });
});

describe("per-exercise tables", () => {
  it("renames and pictures are keyed by exercise id", () => {
    expect(isPerExercise("exercise_renames")).toBe(true);
    expect(isPerExercise("exercise_media")).toBe(true);
    expect(isPerExercise("workouts")).toBe(false);
  });

  it("a newer picture of the same exercise makes an older letter obsolete, another exercise's does not", () => {
    const letter = { table: "exercise_media" as const, op: "upsert" as const, row: row({ photo: PHOTO }) };
    const same = { table: "exercise_media" as const, op: "upsert" as const, row: row() };
    const other = { table: "exercise_media" as const, op: "upsert" as const, row: row({}, "bench") };
    expect(obsoleteDeadLetters([letter], [same]).has(letter)).toBe(true);
    expect(obsoleteDeadLetters([letter], [other]).has(letter)).toBe(false);
    // A rename of the same exercise is another table.
    expect(obsoleteDeadLetters([letter], [{ table: "exercise_renames", op: "upsert", row: { exercise_id: "squat", name: "x", updated_at: AT } }]).has(letter)).toBe(false);
  });
});
