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
  await page.getByRole("button", { name: /^Your feedback \(2\)/ }).click();
  const list = page.getByRole("list", { name: "Your feedback" });
  await expect(list.getByText("Louder rest timer")).toBeVisible();
  await expect(list.getByText("Fixed")).toHaveClass(/chip-on/);
  await expect(list.getByText("Open")).toBeVisible();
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

test("feedback list is collapsed, opens on a new developer answer, and shows the thread", async ({ page }) => {
  await page.route("**/api/feedback", (route) => route.fulfill({ json: { items: threadItems } }));
  await openFeedback(page);
  // Nothing seen yet: the developer's answer opens the list by itself.
  const list = page.getByRole("list", { name: "Your feedback" });
  await expect(list).toBeVisible();
  await expect(page.getByText("New reply")).toBeVisible();
  await list.getByRole("button", { name: /Louder rest timer/ }).click();
  await expect(page.getByText("Done, it is louder now")).toBeVisible();
  await expect(page.getByText(/^Developer -/)).toBeVisible();

  // Seen now: after a reload the list stays collapsed.
  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Feedback/ }).click();
  await expect(page.getByRole("button", { name: /^Your feedback \(2\)/ })).toHaveAttribute("aria-expanded", "false");
});

test("replies to a feedback item from the app", async ({ page }) => {
  const replies: unknown[] = [];
  await page.route("**/api/feedback", (route) => route.fulfill({ json: { items: threadItems } }));
  await page.route("**/api/feedback/1/reply", (route) => {
    replies.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await openFeedback(page);
  await page.getByRole("list", { name: "Your feedback" }).getByRole("button", { name: /Dark mode please/ }).click();
  await page.getByLabel("Reply").fill("I mean a true black theme");
  // exact: the "New reply" chip on another item's row would also match "Reply".
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(page.getByText(/^You -/)).toBeVisible();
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
