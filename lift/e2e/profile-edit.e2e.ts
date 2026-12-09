import { test, expect } from "@playwright/test";

// Profile > Edit opens its own Edit profile screen with the fields that used to
// be in the Personal information section. Blank Supabase, so edits save on this device.

const ageOn = (birth: string) => {
  const now = new Date();
  const d = new Date(birth);
  let age = now.getFullYear() - d.getFullYear();
  if (now.getMonth() < d.getMonth() || (now.getMonth() === d.getMonth() && now.getDate() < d.getDate())) age--;
  return age;
};

test("Edit opens Edit profile; changes show on Profile and survive a reload", async ({ page }) => {
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Add your name")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Personal information/ })).toHaveCount(0);
  await expect(page.getByLabel("Name")).toHaveCount(0);

  // A small pill with a 44px tap target around it.
  const edit = page.getByRole("link", { name: "Edit profile" });
  const hit = (await edit.boundingBox())!;
  expect(hit.height).toBeGreaterThanOrEqual(44);
  expect(hit.width).toBeGreaterThanOrEqual(44);
  const pill = (await edit.locator("span").boundingBox())!;
  expect(pill.height).toBeLessThanOrEqual(32);

  // The camera badge has a 44px tap target that reaches neither the photo's middle nor the name.
  const badge = await page.evaluate(() => {
    const label = document.querySelector('input[aria-label="Change profile picture"]')!.closest("label")!;
    const b = label.getBoundingClientRect();
    const before = getComputedStyle(label, "::before");
    const photo = document.querySelector("a.size-14")!.getBoundingClientRect();
    const name = document.querySelector("p.text-lg.font-bold")!.closest("a")!.getBoundingClientRect();
    const at = (x: number, y: number) => document.elementFromPoint(x, y);
    return {
      width: Number.parseFloat(before.width),
      height: Number.parseFloat(before.height),
      // Offsets are from inside the 1px border; `right` is negative: the area reaches past the badge.
      right: b.right - 1 - Number.parseFloat(before.right),
      nameLeft: name.left,
      middleIsPhoto: !!at(photo.left + photo.width / 2, photo.top + photo.height / 2)?.closest("a.size-14"),
      belowIsBadge: at(b.left + b.width / 2, b.bottom + 8) === label,
    };
  });
  expect(badge.width).toBeGreaterThanOrEqual(44);
  expect(badge.height).toBeGreaterThanOrEqual(44);
  expect(badge.right).toBeLessThanOrEqual(badge.nameLeft);
  expect(badge.middleIsPhoto).toBe(true);
  expect(badge.belowIsBadge).toBe(true);

  await edit.click();
  await expect(page).toHaveURL(/\/profile\/edit$/);
  // The title is screen-reader only: the heading exists, the avatar sits right under the back row.
  await expect(page.getByRole("heading", { name: "Edit profile" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Edit profile" })).toHaveCount(1);
  const back = await page.getByRole("link", { name: "Profile", exact: true }).first().boundingBox();
  const avatarTop = await page.getByTestId("profile-avatar").boundingBox();
  expect(back).not.toBeNull();
  expect(avatarTop).not.toBeNull();
  expect(avatarTop!.y - (back!.y + back!.height)).toBeLessThanOrEqual(80);
  // Still inside the Profile tab.
  await expect(page.getByRole("link", { name: "Profile", exact: true }).last()).toBeVisible();

  await page.getByLabel("Name").fill("Nat Tester");
  await page.getByLabel("Mobile phone").fill("+1 555 0100");
  // exact: the Gender <label> wraps the chips, so the first chip's name contains every chip label.
  await page.getByRole("button", { name: "Female", exact: true }).click();
  await page.getByLabel(/^Date of birth/).fill("1995-04-02");
  await expect(page.getByText(`Date of birth · ${ageOn("1995-04-02")} years old`)).toBeVisible();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();

  await page.locator("header").getByRole("link", { name: "Profile" }).click();
  await expect(page).toHaveURL(/\/profile$/);
  await expect(page.getByText("Nat Tester", { exact: true })).toBeVisible();
  // No height or weight yet, so the third tile is the age.
  await expect(page.getByText("Age", { exact: true })).toBeVisible();
  await expect(page.getByText(String(ageOn("1995-04-02")), { exact: true })).toBeVisible();

  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Nat Tester", { exact: true })).toBeVisible();

  // The photo circle opens the same screen.
  await page.locator("a.size-14").click();
  await expect(page).toHaveURL(/\/profile\/edit$/);
  await expect(page.getByLabel("Name")).toHaveValue("Nat Tester");
  await expect(page.getByLabel("Mobile phone")).toHaveValue("+1 555 0100");
  await expect(page.getByRole("button", { name: "Female", exact: true })).toHaveClass(/chip-on/);
  await expect(page.getByLabel(/^Date of birth/)).toHaveValue("1995-04-02");

  // And so does the name.
  await page.goBack();
  await page.getByText("Nat Tester", { exact: true }).click();
  await expect(page).toHaveURL(/\/profile\/edit$/);
});

test("going back right after typing still saves the edit", async ({ page }) => {
  await page.goto("/profile/edit");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Name").fill("Quick Back");
  // Before the autosave fires.
  await page.locator("header").getByRole("link", { name: "Profile" }).click();
  await expect(page).toHaveURL(/\/profile$/);
  await expect(page.getByText("Quick Back", { exact: true })).toBeVisible();
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Quick Back", { exact: true })).toBeVisible();
});

test("the photo can be set and removed on Edit profile and shows on Profile", async ({ page }) => {
  await page.goto("/profile/edit");
  await page.waitForLoadState("networkidle");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  await page.getByLabel("Change profile picture").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: png });
  await expect(page.getByAltText("Profile picture")).toBeVisible();
  await page.locator("header").getByRole("link", { name: "Profile" }).click();
  await expect(page.getByAltText("Profile picture")).toBeVisible();
  await page.locator("a.size-14").click();
  await expect(page).toHaveURL(/\/profile\/edit$/);
  await page.getByRole("button", { name: "Remove photo" }).click();
  await expect(page.getByAltText("Profile picture")).toHaveCount(0);
});

test("Profile and Edit profile fit at 320px and on desktop", async ({ page }) => {
  for (const size of [{ width: 320, height: 700 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(size);
    for (const path of ["/profile", "/profile/edit"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expect(page.getByRole("link", { name: path === "/profile" ? "Edit profile" : "Profile", exact: true }).first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
    }
  }
});
