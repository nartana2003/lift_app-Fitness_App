import { createHmac } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";

// Profile > Feedback. Blank Supabase and a blank GITHUB_FEEDBACK_TOKEN
// (playwright.config.ts), so the real route answers 503 and no spec can open a
// real GitHub issue. The send and status-list cases stub /api/feedback.

async function openFeedback(page: Page) {
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Feedback/ }).click();
}

test("sends feedback and thanks the user", async ({ page }) => {
  const posted: unknown[] = [];
  await page.route("**/api/feedback", async (route) => {
    if (route.request().method() === "POST") {
      posted.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true, number: 12 } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await openFeedback(page);

  const box = page.getByLabel("Feedback message");
  await box.fill("  Please add a plate calculator  ");
  await expect(page.getByText("33 / 2000")).toBeVisible();
  await page.getByRole("button", { name: "Send" }).click();

  await expect(page.getByText("Thanks, your feedback was sent.")).toBeVisible();
  await expect(box).toHaveValue("");
  expect(posted).toEqual([{ message: "Please add a plate calculator" }]);
});

test("shows the not-set-up message from the real route and keeps the text", async ({ page }) => {
  await openFeedback(page);
  await page.getByLabel("Feedback message").fill("Keep this text");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Feedback is not set up yet.")).toBeVisible();
  await expect(page.getByLabel("Feedback message")).toHaveValue("Keep this text");
});

test("lists past feedback with Open and Fixed status", async ({ page }) => {
  await page.route("**/api/feedback", (route) =>
    route.fulfill({
      json: {
        items: [
          { number: 2, message: "Louder rest timer", created_at: "2026-11-02T10:00:00Z", status: "fixed" },
          { number: 1, message: "Dark mode please", created_at: "2026-11-01T10:00:00Z", status: "open" },
        ],
      },
    }),
  );
  await openFeedback(page);
  await expect(page.getByText("Your messages")).toBeVisible();
  const list = page.getByRole("list", { name: "Your feedback" });
  await expect(list.getByRole("link")).toHaveCount(2);
  await expect(list.getByText("Louder rest timer")).toBeVisible();
  await expect(list.getByText("Fixed")).toHaveClass(/bg-accent/);
  await expect(list.getByText("Open")).toBeVisible();
  await expect(list.getByText("Open")).not.toHaveClass(/bg-accent/);
  // Two messages: the filter chips already show, but there is no Show more row.
  const chips = page.getByRole("group", { name: "Filter messages" });
  await expect(chips.getByRole("button", { name: "All 2" })).toHaveAttribute("aria-pressed", "true");
  await expect(chips.getByRole("button", { name: "Open 1" })).toBeVisible();
  await expect(chips.getByRole("button", { name: "Fixed 1" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Show (more|less)/ })).toHaveCount(0);
});

test("more than 5 messages: open first, filter chips with counts, Show more and Show less at 390px", async ({ page }) => {
  // 1 open and 12 fixed or closed, newest is a fixed one.
  const items = [
    { number: 1, message: "Weekly snapshot seems off", created_at: "2026-10-01T10:00:00Z", status: "open" },
    ...Array.from({ length: 12 }, (_, k) => ({
      number: 10 + k,
      message: `Fixed thing ${k}`,
      created_at: new Date(Date.UTC(2026, 10, 1 + k)).toISOString(),
      status: k === 0 ? "closed" : "fixed",
    })),
  ];
  await page.route("**/api/feedback", (route) => route.fulfill({ json: { items } }));
  await openFeedback(page);
  const list = page.getByRole("list", { name: "Your feedback" });
  const rows = list.getByRole("link");
  const chips = page.getByRole("group", { name: "Filter messages" });
  const chip = (name: string) => chips.getByRole("button", { name });

  // First 5, the open one on top, then newest first.
  await expect(rows).toHaveCount(5);
  await expect(rows.first()).toContainText("Weekly snapshot seems off");
  await expect(rows.nth(1)).toContainText("Fixed thing 11");
  await expect(chip("All 13")).toHaveAttribute("aria-pressed", "true");
  await expect(chip("Open 1")).toHaveAttribute("aria-pressed", "false");
  await expect(chip("Fixed 12")).toHaveAttribute("aria-pressed", "false");

  // Show more adds 10 at a time, then turns into Show less.
  await page.getByRole("button", { name: "Show more 8 more" }).click();
  await expect(rows).toHaveCount(13);
  await page.getByRole("button", { name: "Show less" }).click();
  await expect(rows).toHaveCount(5);

  // Open filter: only the open message, no bottom row.
  await page.getByRole("button", { name: "Show more 8 more" }).click();
  await chip("Open 1").click();
  await expect(chip("Open 1")).toHaveAttribute("aria-pressed", "true");
  await expect(rows).toHaveCount(1);
  await expect(page.getByRole("button", { name: /Show (more|less)/ })).toHaveCount(0);

  // Fixed filter (closed counts here too) starts again at 5.
  await chip("Fixed 12").click();
  await expect(rows).toHaveCount(5);
  await expect(list.getByText("Closed")).toHaveCount(0);
  await page.getByRole("button", { name: "Show more 7 more" }).click();
  await expect(rows).toHaveCount(12);
  await expect(list.getByText("Closed")).toBeVisible();
  await expect(list.getByText("Open")).toHaveCount(0);

  // Nothing overflows or scrolls sideways at 390px.
  const box = await chip("Fixed 12").boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  // A row still opens its thread.
  await rows.first().click();
  await expect(page).toHaveURL(/\/profile\/feedback\/21$/);
});

test("real route: 503 without a token, empty list in local-only mode", async ({ request }) => {
  const post = await request.post("/api/feedback", { data: { message: "hi" } });
  expect(post.status()).toBe(503);
  expect(await post.json()).toEqual({ unavailable: true });

  const get = await request.get("/api/feedback");
  expect(get.status()).toBe(200);
  expect(await get.json()).toEqual({ items: [] });
});

test("other Profile sections still open beside Feedback", async ({ page }) => {
  await openFeedback(page);
  await page.getByRole("button", { name: /^Preferences/ }).click();
  await expect(page.getByRole("radiogroup", { name: "Theme" })).toBeVisible();
  await expect(page.getByLabel("Feedback message")).toBeVisible();
});

const threadItems = [
  {
    number: 2,
    message: "Louder rest timer",
    created_at: "2026-11-02T10:00:00Z",
    status: "fixed",
    replies: [{ from: "developer", body: "Done, it is louder now", created_at: "2026-11-03T10:00:00Z" }],
  },
  { number: 1, message: "Dark mode please", created_at: "2026-11-01T10:00:00Z", status: "open", replies: [] },
];

test("a new developer answer shows a dot until its thread is opened", async ({ page }) => {
  await page.route("**/api/feedback", (route) => route.fulfill({ json: { items: threadItems } }));
  await openFeedback(page);
  const list = page.getByRole("list", { name: "Your feedback" });
  const row = list.getByRole("link", { name: /Louder rest timer/ });
  await expect(row).toContainText("new reply");
  await expect(list.getByRole("link", { name: /Dark mode please/ })).not.toContainText("new reply");
  await row.click();
  await expect(page).toHaveURL(/\/profile\/feedback\/2$/);
  await expect(page.getByText("Done, it is louder now")).toBeVisible();
  await expect(page.getByText(/^Developer, /)).toBeVisible();

  // Seen now: back on Profile the dot is gone, also after a reload.
  await page.getByRole("link", { name: "Feedback", exact: true }).click();
  await expect(row).toBeVisible();
  await expect(row).not.toContainText("new reply");
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(row).not.toContainText("new reply");
});

test("replies to a feedback item from the app", async ({ page }) => {
  const replies: unknown[] = [];
  await page.route("**/api/feedback", (route) => route.fulfill({ json: { items: threadItems } }));
  await page.route("**/api/feedback/1/reply", (route) => {
    replies.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await openFeedback(page);
  await page.getByRole("list", { name: "Your feedback" }).getByRole("link", { name: /Dark mode please/ }).click();
  await page.getByLabel("Reply", { exact: true }).fill("I mean a true black theme");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByRole("list", { name: "Conversation" }).getByText("I mean a true black theme")).toBeVisible();
  expect(replies).toEqual([{ message: "I mean a true black theme" }]);
});

test("the feedback push link opens Profile > Feedback expanded", async ({ page }) => {
  await page.route("**/api/feedback", (route) => route.fulfill({ json: { items: [threadItems[1]] } }));
  await page.goto("/profile?feedback=open");
  await expect(page.getByRole("list", { name: "Your feedback" })).toBeVisible();
});

test("real webhook route: rejects a bad signature, accepts a signed user reply as ignored", async ({ request }) => {
  const body = JSON.stringify({ action: "created", issue: { number: 3 }, comment: { body: "User: hi", user: { login: "nartana2003", type: "User" } } });
  const headers = { "content-type": "application/json", "x-github-event": "issue_comment" };
  const bad = await request.post("/api/webhooks/github", { data: body, headers: { ...headers, "x-hub-signature-256": "sha256=00" } });
  expect(bad.status()).toBe(401);
  const sig = `sha256=${createHmac("sha256", "e2e-webhook-secret").update(body).digest("hex")}`;
  const ok = await request.post("/api/webhooks/github", { data: body, headers: { ...headers, "x-hub-signature-256": sig } });
  expect(ok.status()).toBe(200);
  expect(await ok.json()).toEqual({ ignored: true });
});
