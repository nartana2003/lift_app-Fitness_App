import { afterAll, beforeAll, expect, it } from "vitest";
import { admin, anonClient, createUser, deleteUser, type TestUser } from "./local";

// The meal-photos bucket (migration 0014): private, and each account only reaches its own folder.
let alice: TestUser;
let bob: TestUser;
const BUCKET = "meal-photos";
const path = () => `${alice.id}/meal.jpg`;
const jpeg = (text: string) => new Blob([text], { type: "image/jpeg" });
const bucket = (user: TestUser) => user.client.storage.from(BUCKET);
const stored = async () => (await admin.storage.from(BUCKET).download(path())).data?.text();

beforeAll(async () => {
  alice = await createUser();
  bob = await createUser();
  expect((await bucket(alice).upload(path(), jpeg("one"), { upsert: true })).error).toBeNull();
});

afterAll(async () => {
  if (alice) await admin.storage.from(BUCKET).remove([path()]);
  await deleteUser(alice);
  await deleteUser(bob);
});

it("another account, or nobody, cannot read, replace, add to or delete from the folder", async () => {
  expect((await bucket(bob).download(path())).error).not.toBeNull();
  expect((await anonClient().storage.from(BUCKET).download(path())).error).not.toBeNull();
  expect((await fetch(admin.storage.from(BUCKET).getPublicUrl(path()).data.publicUrl)).ok).toBe(false);
  expect((await bucket(bob).upload(path(), jpeg("bob"), { upsert: true })).error).not.toBeNull();
  expect((await bucket(bob).upload(`${alice.id}/other.jpg`, jpeg("bob"))).error).not.toBeNull();
  await bucket(bob).remove([path()]);
  expect(await stored()).toBe("one");
});

it("the owner can read, replace and delete it", async () => {
  expect(await (await bucket(alice).download(path())).data?.text()).toBe("one");
  expect((await bucket(alice).upload(path(), jpeg("two"), { upsert: true })).error).toBeNull();
  expect(await stored()).toBe("two");
  expect((await bucket(alice).remove([path()])).error).toBeNull();
  expect(await stored()).toBeUndefined();
});
