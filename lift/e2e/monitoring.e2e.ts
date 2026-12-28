import { test, expect } from "@playwright/test";

// Monitoring is off in this build (blank DSN, see playwright.config.ts).

test("an unknown page shows Page not found and leads back to Home", async ({ page }) => {
  const res = await page.goto("/no-such-page");
  expect(res?.status()).toBe(404);
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await page.getByRole("link", { name: "Go to Home" }).click();
  await expect(page).toHaveURL("/");
});

test("the health check answers a small fixed body", async ({ request }) => {
  const res = await request.get("/api/health");
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
});

test("nothing is sent to Sentry without a DSN, even after an error", async ({ page }) => {
  const sent: string[] = [];
  page.on("request", (r) => {
    if (/sentry/i.test(new URL(r.url()).hostname)) sent.push(r.url());
  });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error("test error");
    }, 0);
  });
  await page.waitForTimeout(1000);
  expect(sent).toEqual([]);
});
