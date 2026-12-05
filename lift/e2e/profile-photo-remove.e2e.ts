import { test, expect } from "@playwright/test";

// Profile: a set photo can be removed, which brings back the initial.

test("Remove photo clears the profile picture", async ({ page }) => {
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("button", { name: "Remove photo" })).toHaveCount(0);

  // Picked through the real file input, so the photo goes through Dexie and the page's live query.
  // (A row written straight to IndexedDB is invisible to live queries until a reload.)
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  await page.getByLabel("Change profile picture").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: png });
  await expect(page.getByAltText("Profile picture")).toBeVisible();
  await page.getByRole("button", { name: "Remove photo" }).click();
  await expect(page.getByAltText("Profile picture")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Remove photo" })).toHaveCount(0);
});
