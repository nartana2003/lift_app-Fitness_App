import { test, expect } from "@playwright/test";

// Forgot password. The e2e build has blank Supabase (playwright.config.ts), so
// the email send and the password save cannot reach a server here: those calls
// are covered by lib/__tests__/passwordReset*.test.ts with a fake client. These
// specs drive the real pages: the link, the validation, the messages from the
// failed-link redirect and the existing sign-in and create-account forms.

test("sign in shows Forgot password and asks for an email first", async ({ page }) => {
  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  const forgot = page.getByRole("button", { name: "Forgot password?" });
  await expect(forgot).toBeVisible();
  await forgot.click();
  await expect(page.getByText("Sign-in is not set up yet.")).toBeVisible();
});

test("create account hides Forgot password and sign in brings it back", async ({ page }) => {
  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "New here? Create an account" }).click();
  await expect(page.getByRole("button", { name: "Forgot password?" })).toHaveCount(0);
  await page.getByRole("button", { name: "Have an account? Sign in" }).click();
  await expect(page.getByRole("button", { name: "Forgot password?" })).toBeVisible();
});

test("a failed reset link shows the reset message, a plain failed link keeps the old one", async ({ page }) => {
  await page.goto("/login?error=link&next=%2Freset-password");
  await expect(page.getByText("That reset link has expired or was already used. Request a new one.")).toBeVisible();
  await page.goto("/login?error=link");
  await expect(page.getByText("That link did not work. Sign in, or create the account again.")).toBeVisible();
});

test("after a reset the login page tells the user to sign in", async ({ page }) => {
  await page.goto("/login?reset=done");
  await expect(page.getByText("Password updated. Sign in with your new password.")).toBeVisible();
});

test("reset page checks length and match before saving", async ({ page }) => {
  await page.goto("/reset-password");
  await page.waitForLoadState("networkidle");
  const password = page.getByPlaceholder("New password", { exact: true });
  const confirm = page.getByPlaceholder("Confirm new password");
  await expect(page.getByText("Choose a new password.")).toBeVisible();

  await password.fill("abc");
  await confirm.fill("abc");
  await page.getByRole("button", { name: "Save password" }).click();
  // The field's own minLength stops a short password in the browser before the form submits.
  expect(await password.evaluate((el: HTMLInputElement) => el.validity.tooShort)).toBe(true);
  await expect(page.getByText("Sign-in is not set up yet.")).toHaveCount(0);

  await password.fill("secret1");
  await confirm.fill("secret2");
  await page.getByRole("button", { name: "Save password" }).click();
  await expect(page.getByText("Passwords do not match.")).toBeVisible();

  await page.getByRole("button", { name: "Show password" }).first().click();
  await expect(password).toHaveAttribute("type", "text");

  await password.fill("secret1");
  await confirm.fill("secret1");
  await page.getByRole("button", { name: "Save password" }).click();
  await expect(page.getByText("Sign-in is not set up yet.")).toBeVisible();
});

test("the reset email link without a working token lands on the reset message", async ({ page }) => {
  await page.goto("/auth/confirm?token_hash=abc&type=recovery&next=%2Freset-password");
  await expect(page).toHaveURL(/\/login\?.*error=link/);
  await expect(page.getByText("That reset link has expired or was already used. Request a new one.")).toBeVisible();
});

test("the reset email link refuses other token types", async ({ page }) => {
  await page.goto("/auth/confirm?token_hash=abc&type=signup&next=%2Freset-password");
  await expect(page).toHaveURL(/\/login\?.*error=link/);
});
