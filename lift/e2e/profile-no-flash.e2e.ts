import { test, expect, type Page } from "@playwright/test";

// Issue 41: the Profile tab showed placeholders (initial "L", default "kg"
// summary, no Body summary) and then swapped them for the real values a moment
// later. And Profile > Feedback showed the past feedback list about 10 s after
// the box. Local-only build (blank Supabase), so /api/feedback is stubbed.

/** Writes rows straight into the app's IndexedDB (the page must have opened it once). */
async function seed(page: Page, rows: { store: string; value: unknown }[]) {
  await page.evaluate(
    (rows) =>
      new Promise<void>((res, rej) => {
        const open = indexedDB.open("lift");
        open.onerror = () => rej(open.error);
        open.onsuccess = () => {
          const idb = open.result;
          const tx = idb.transaction([...new Set(rows.map((r) => r.store))], "readwrite");
          for (const r of rows) tx.objectStore(r.store).put(r.value);
          tx.oncomplete = () => {
            idb.close();
            res();
          };
          tx.onerror = () => rej(tx.error);
        };
      }),
    rows,
  );
}

type Frame = { skeleton: boolean; name: string | null; photo: boolean; initial: string | null; body: string | null; prefs: string | null };

/** Records what the Profile header and summaries show on every animation frame from the first one. */
async function recordFrames(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __frames: string[] };
    w.__frames = [];
    const tick = () => {
      const prefs = [...document.querySelectorAll("section > button")].find((b) => b.textContent?.startsWith("Preferences"));
      const body = [...document.querySelectorAll("section > button")].find((b) => b.textContent?.startsWith("Body"));
      const f = {
        skeleton: !!document.querySelector('[data-testid="profile-skeleton"]'),
        name: document.querySelector("p.text-lg.font-bold")?.textContent ?? null,
        photo: !!document.querySelector('img[alt="Profile picture"]'),
        // The photo circle is a link to Edit profile.
        initial: document.querySelector("a.size-14")?.textContent?.trim() || null,
        body: body?.textContent ?? null,
        prefs: prefs?.textContent ?? null,
      };
      const s = JSON.stringify(f);
      if (w.__frames.at(-1) !== s) w.__frames.push(s);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

const frames = async (page: Page): Promise<Frame[]> =>
  (await page.evaluate(() => (window as unknown as { __frames: string[] }).__frames)).map((s) => JSON.parse(s) as Frame);

test("Profile shows a skeleton, then the saved name, photo, body summary and settings in one step", async ({ page }) => {
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await seed(page, [
    { store: "meta", value: { key: "profile", value: { name: "Sam Lifter", email: "sam@example.com", phone: "", gender: "", birth_date: "" } } },
    { store: "meta", value: { key: "avatar", value: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" } },
    { store: "meta", value: { key: "settings", value: { unit: "lb" } } },
    { store: "meta", value: { key: "default_rest_sec", value: 120 } },
    { store: "measurements", value: { id: "h1", type: "height", value: 180, date: "2026-11-01" } },
    { store: "measurements", value: { id: "w1", type: "body_weight", value: 80, date: "2026-11-01" } },
  ]);

  await recordFrames(page);
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Sam Lifter", { exact: true })).toBeVisible();
  await expect(page.getByAltText("Profile picture")).toBeVisible();

  const seen = await frames(page);
  const shown = seen.filter((f) => f.name !== null);
  const last = seen.at(-1)!;
  expect(last).toMatchObject({ skeleton: false, name: "Sam Lifter", photo: true });
  expect(last.body).toContain("5 ft 10.9 in · 176.4 lb · BMI 24.7");
  expect(last.prefs).toContain("lb");
  expect(last.prefs).toContain("Rest 2:00");
  // Every painted frame with content is already the final one: no placeholder swapped out later.
  for (const f of shown) expect(f).toEqual(last);
  // Before that only the skeleton (or nothing) was on screen: never the "L" initial, the default unit or a missing Body summary.
  for (const f of seen.filter((f) => f.name === null)) {
    expect(f.initial).toBeNull();
    expect(f.photo).toBe(false);
    expect(f.body).toBeNull();
    expect(f.prefs).toBeNull();
  }
});

test("a fresh device shows the skeleton, then Add your name with no flash of the L initial over it", async ({ page }) => {
  await recordFrames(page);
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Add your name")).toBeVisible();
  const seen = await frames(page);
  for (const f of seen.filter((f) => f.name !== null)) expect(f).toEqual(seen.at(-1));
  for (const f of seen.filter((f) => f.name === null)) expect(f.initial).toBeNull();
});

const items = [
  { number: 2, message: "Louder rest timer", created_at: "2026-11-02T10:00:00Z", status: "fixed", replies: [] },
  { number: 1, message: "Dark mode please", created_at: "2026-11-01T10:00:00Z", status: "open", replies: [] },
];

test("the feedback list is fetched when Profile opens, so it is there as soon as Feedback is opened", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/feedback", async (route) => {
    calls++;
    // A slow server (Supabase then GitHub).
    await new Promise((r) => setTimeout(r, 1500));
    return route.fulfill({ json: { items } });
  });
  await page.goto("/profile");
  // networkidle waits for the request Profile started on its own.
  await page.waitForLoadState("networkidle");
  expect(calls).toBe(1);
  await page.getByRole("button", { name: /^Feedback/ }).click();
  await expect(page.getByLabel("Feedback message")).toBeVisible();
  await expect(page.getByRole("list", { name: "Your feedback" }).getByRole("link")).toHaveCount(2, { timeout: 500 });
  expect(calls).toBe(1);
});

test("on the next visit the saved list shows at once while the server is still answering", async ({ page }) => {
  let hold = false;
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/feedback", async (route) => {
    if (hold) await held;
    return route.fulfill({ json: { items: hold ? [{ ...items[0], status: "open" }, ...items.slice(1), { number: 3, message: "New one", created_at: "2026-11-03T10:00:00Z", status: "open", replies: [] }] : items } });
  });
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Feedback/ }).click();
  await expect(page.getByRole("list", { name: "Your feedback" }).getByRole("link")).toHaveCount(2);

  // The server is now slow and never answers until released.
  hold = true;
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
  await page.getByRole("button", { name: /^Feedback/ }).click();
  await expect(page.getByLabel("Feedback message")).toBeVisible();
  await expect(page.getByRole("list", { name: "Your feedback" }).getByRole("link")).toHaveCount(2, { timeout: 1000 });

  // The fresh copy replaces it in place when it lands.
  release();
  await expect(page.getByRole("list", { name: "Your feedback" }).getByRole("link")).toHaveCount(3);
});

test("offline: the saved list still shows and the box still works", async ({ page }) => {
  let fail = false;
  await page.route("**/api/feedback", (route) => (fail ? route.abort() : route.fulfill({ json: { items } })));
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Feedback/ }).click();
  await expect(page.getByRole("list", { name: "Your feedback" }).getByRole("link")).toHaveCount(2);

  fail = true;
  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Feedback/ }).click();
  await expect(page.getByRole("list", { name: "Your feedback" }).getByRole("link")).toHaveCount(2);
  await page.getByLabel("Feedback message").fill("Still works");
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
});
