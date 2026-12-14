import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { admin, anonClient, createUser, deleteUser, type TestUser } from "./local";

// Row-level security: one account can never read or change another's data.
let alice: TestUser;
let bob: TestUser;
const workoutId = randomUUID();
const exerciseId = `it-${randomUUID()}`;
const photoPath = () => `${alice.id}/it.jpg`;

beforeAll(async () => {
  alice = await createUser();
  bob = await createUser();
  const workout = await alice.client.from("workouts").insert({ id: workoutId, notes: "alice" });
  if (workout.error) throw workout.error;
  const exercise = await alice.client
    .from("exercises")
    .insert({ id: exerciseId, name: "Alice press", tiktok_url: "https://example.test", owner_id: alice.id });
  if (exercise.error) throw exercise.error;
  const photo = await alice.client.storage.from("progress-photos").upload(photoPath(), new Blob(["x"], { type: "image/jpeg" }));
  if (photo.error) throw photo.error;
});

afterAll(async () => {
  if (alice) await admin.storage.from("progress-photos").remove([photoPath()]);
  await deleteUser(alice);
  await deleteUser(bob);
});

const aliceNotes = async () => (await admin.from("workouts").select("notes").eq("id", workoutId)).data;

describe("another account", () => {
  it("cannot read the workout, custom exercise, profile or photo", async () => {
    for (const [table, id] of [["workouts", workoutId], ["exercises", exerciseId], ["profiles", alice.id]]) {
      const { data, error } = await bob.client.from(table).select("id").eq("id", id);
      expect(error).toBeNull();
      expect(data).toEqual([]);
    }
    expect((await bob.client.storage.from("progress-photos").download(photoPath())).error).not.toBeNull();
  });

  it("cannot change or delete the workout", async () => {
    await bob.client.from("workouts").update({ notes: "bob" }).eq("id", workoutId);
    await bob.client.from("workouts").delete().eq("id", workoutId);
    expect(await aliceNotes()).toEqual([{ notes: "alice" }]);
  });

  it("cannot insert a row in the owner's name", async () => {
    const { error } = await bob.client.from("workouts").insert({ id: randomUUID(), user_id: alice.id });
    expect(error?.code).toBe("42501");
  });
});

describe("the owner and signed-out visitors", () => {
  it("lets the owner read the profile created at sign-up and the workout", async () => {
    expect((await alice.client.from("profiles").select("id")).data).toEqual([{ id: alice.id }]);
    expect((await alice.client.from("workouts").select("id")).data).toEqual([{ id: workoutId }]);
  });

  it("shows a signed-out visitor no workouts", async () => {
    const { data } = await anonClient().from("workouts").select("id").eq("id", workoutId);
    expect(data ?? []).toEqual([]);
  });
});
