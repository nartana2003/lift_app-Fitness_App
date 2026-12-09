import { test, expect, type Page } from "@playwright/test";

// Profile > Feedback list and the thread screen (/profile/feedback/[issue]).
// Blank GitHub token in the e2e build, so /api/feedback and the reply route are
// stubbed: the stub keeps a small in-memory "server" for the whole flow.

type Item = { number: number; message: string; created_at: string; status: string; replies: { from: string; body: string; created_at: string }[] };

async function fakeServer(page: Page, items: Item[]) {
  const posted: unknown[] = [];
  await page.route("**/api/feedback", async (route) => {
    if (route.request().method() === "POST") {
      const { message } = route.request().postDataJSON() as { message: string };
      posted.push({ message });
      items.unshift({ number: 40 + items.length, message, created_at: new Date().toISOString(), status: "open", replies: [] });
      return route.fulfill({ json: { ok: true, number: items[0].number } });
    }
    return route.fulfill({ json: { items } });
  });
  await page.route("**/api/feedback/*/reply", async (route) => {
    const n = Number(new URL(route.request().url()).pathname.split("/")[3]);
    const { message } = route.request().postDataJSON() as { message: string };
    posted.push({ n, message });
    items.find((i) => i.number === n)?.replies.push({ from: "you", body: message, created_at: new Date().toISOString() });
    return route.fulfill({ json: { ok: true } });
  });
  return posted;
}

async function openFeedback(page: Page) {
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^Feedback/ }).click();
}

const answered: Item = {
  number: 5,
  message: "Rest timer is too quiet",
  created_at: "2026-12-03T10:00:00Z",
  status: "fixed",
  replies: [{ from: "developer", body: "Made it louder in the next build", created_at: "2026-12-04T10:00:00Z" }],
};

// Replies are only taken while the issue is open; the reply-bar tests use this one.
const open: Item = { ...answered, status: "open" };

test("send a message, open its thread, reply and go back to the open Feedback section", async ({ page }) => {
  const items: Item[] = [structuredClone(answered)];
  const posted = await fakeServer(page, items);
  await openFeedback(page);

  // Send: the new message lands at the top of the list.
  await page.getByLabel("Feedback message").fill("Add a plate calculator\nfor the barbell");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Thanks, your feedback was sent.")).toBeVisible();
  const list = page.getByRole("list", { name: "Your feedback" });
  await expect(list.getByRole("link")).toHaveCount(2);
  const mine = list.getByRole("link").first();
  await expect(mine).toContainText("Add a plate calculator");
  await expect(mine).not.toContainText("for the barbell");
  await expect(mine).toContainText("Open");

  // Thread: the message is the first bubble, shown once, with the Profile tab still active.
  await mine.click();
  await expect(page).toHaveURL(/\/profile\/feedback\/\d+$/);
  await expect(page.getByRole("heading", { name: "Add a plate calculator" })).toBeVisible();
  const chat = page.getByRole("list", { name: "Conversation" });
  await expect(chat.getByRole("listitem")).toHaveCount(1);
  await expect(chat.getByRole("listitem").first()).toContainText("for the barbell");
  await expect(page.getByText("for the barbell")).toHaveCount(1);
  await expect(page.getByRole("navigation").getByRole("link", { name: "Profile" })).toHaveClass(/text-accent/);

  // Reply: empty is disabled, then the reply shows as a second bubble on the right.
  const send = page.getByRole("button", { name: "Send reply" });
  await expect(send).toBeDisabled();
  await page.getByLabel("Reply", { exact: true }).fill("Kg and lb please");
  await page.getByLabel("Reply", { exact: true }).press("Enter");
  await expect(chat.getByRole("listitem")).toHaveCount(2);
  await expect(chat.getByRole("listitem").nth(1)).toContainText("Kg and lb please");
  await expect(page.getByLabel("Reply", { exact: true })).toHaveValue("");
  expect(posted).toEqual([{ message: "Add a plate calculator\nfor the barbell" }, { n: items[0].number, message: "Kg and lb please" }]);

  // Back: Profile with the Feedback section still open.
  await page.getByRole("link", { name: "Feedback", exact: true }).click();
  await expect(page).toHaveURL(/\/profile\?feedback=open$/);
  await expect(page.getByLabel("Feedback message")).toBeVisible();
  await expect(list.getByRole("link")).toHaveCount(2);
});

test("the new-reply dot goes away after the thread is opened", async ({ page }) => {
  await fakeServer(page, [structuredClone(answered)]);
  await openFeedback(page);
  const row = page.getByRole("list", { name: "Your feedback" }).getByRole("link", { name: /Rest timer is too quiet/ });
  await expect(row).toContainText("new reply");
  await expect(row).toContainText("Fixed");
  await row.click();
  await expect(page.getByText("Made it louder in the next build")).toBeVisible();
  await expect(page.getByText(/^Developer, /)).toBeVisible();
  await page.getByRole("link", { name: "Feedback", exact: true }).click();
  await expect(row).toBeVisible();
  await expect(row).not.toContainText("new reply");
});

test("the collapsed Feedback header shows a new-reply dot until the thread is opened", async ({ page }) => {
  await fakeServer(page, [structuredClone(answered)]);
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  const header = page.getByRole("button", { name: /^Feedback/ });
  await expect(header).toHaveAttribute("aria-expanded", "false");
  await expect(header.getByRole("img", { name: "new reply" })).toBeVisible();
  await header.click();
  await expect(header.getByRole("img", { name: "new reply" })).toHaveCount(0);
  await page.getByRole("link", { name: /Rest timer is too quiet/ }).click();
  await expect(page.getByText("Made it louder in the next build")).toBeVisible();
  await page.goto("/profile");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("button", { name: /^Feedback/ }).getByRole("img", { name: "new reply" })).toHaveCount(0);
});

test("a reply error keeps the text and shows the existing message", async ({ page }) => {
  await fakeServer(page, [structuredClone(open)]);
  await page.route("**/api/feedback/5/reply", (route) => route.fulfill({ status: 429, json: {} }));
  await page.goto("/profile/feedback/5");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Reply", { exact: true }).fill("Hello?");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByText("Too many messages, try again in a minute.")).toBeVisible();
  await expect(page.getByLabel("Reply", { exact: true })).toHaveValue("Hello?");
});

test("an unknown issue shows Message not found with the back link", async ({ page }) => {
  await fakeServer(page, [structuredClone(answered)]);
  await page.goto("/profile/feedback/999");
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Message not found")).toBeVisible();
  await page.getByRole("link", { name: "Feedback", exact: true }).click();
  await expect(page.getByLabel("Feedback message")).toBeVisible();
});

test("only plain digits open a thread: 5.0, 0x5, 5e0 and a leading space show Message not found", async ({ page }) => {
  await fakeServer(page, [structuredClone(answered)]);
  for (const id of ["5.0", "0x5", "5e0", "%205"]) {
    await page.goto(`/profile/feedback/${id}`);
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("Message not found"), id).toBeVisible();
    await expect(page.getByRole("heading", { name: "Rest timer is too quiet" })).toHaveCount(0);
  }
  await page.goto("/profile/feedback/5");
  await expect(page.getByRole("heading", { name: "Rest timer is too quiet" })).toBeVisible();
});

test("offline with nothing saved shows the existing error text", async ({ page }) => {
  await page.route("**/api/feedback", (route) => route.abort());
  await page.goto("/profile/feedback/5");
  await expect(page.getByText("Could not send. Check your connection and try again.")).toBeVisible();
});

async function offenders(page: Page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    // Same rule as overflow-01: nothing past the right edge unless inside its own horizontal scroller.
    const scrolls = (el: Element | null) => {
      for (let p = el?.parentElement; p; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox === "auto" || ox === "scroll") return true;
      }
      return false;
    };
    const bad: string[] = [];
    for (const el of document.body.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.right <= vw + 1 || getComputedStyle(el).position === "fixed" || scrolls(el)) continue;
      bad.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)} right=${Math.round(r.right)}`);
    }
    return { vw, scrollWidth: document.documentElement.scrollWidth, bad: bad.slice(0, 5) };
  });
}

for (const width of [320, 390]) {
  test(`a long thread and the list fit a ${width}px phone`, async ({ page }) => {
    const long = "Averyveryverylongwordwithoutanyspaces".repeat(8) + " and then a long sentence that keeps going ".repeat(10);
    await fakeServer(page, [
      { ...structuredClone(open), message: long, replies: [{ from: "developer", body: long, created_at: "2026-12-04T10:00:00Z" }, { from: "you", body: long, created_at: "2026-12-05T10:00:00Z" }] },
    ]);
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/profile/feedback/5");
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("list", { name: "Conversation" }).getByRole("listitem")).toHaveCount(3);
    const thread = await offenders(page);
    expect(thread.bad, `scrollWidth ${thread.scrollWidth} / viewport ${thread.vw}`).toEqual([]);
    expect(thread.scrollWidth).toBeLessThanOrEqual(thread.vw);
    const send = await page.getByRole("button", { name: "Send reply" }).boundingBox();
    expect(send!.width).toBeGreaterThanOrEqual(44);
    expect(send!.height).toBeGreaterThanOrEqual(44);

    await openFeedback(page);
    await expect(page.getByRole("list", { name: "Your feedback" }).getByRole("link")).toHaveCount(1);
    const list = await offenders(page);
    expect(list.bad).toEqual([]);
    expect(list.scrollWidth).toBeLessThanOrEqual(list.vw);
  });
}

test("the reply bar is pinned at the bottom, above the tab bar, with no sideways scroll", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await fakeServer(page, [structuredClone(open)]);
  await page.goto("/profile/feedback/5");
  await page.waitForLoadState("networkidle");
  const input = page.getByLabel("Reply", { exact: true });
  await expect(input).toBeVisible();
  const nav = (await page.getByRole("navigation").boundingBox())!;
  const box = (await input.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(nav.y);
  expect(nav.y - (box.y + box.height)).toBeLessThan(40);
  expect(box.y).toBeGreaterThan(780 / 2);
  await expect.poll(async () => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // Still pinned after the page scrolls.
  await page.mouse.wheel(0, 400);
  const after = (await input.boundingBox())!;
  expect(Math.abs(after.y - box.y)).toBeLessThan(1);
});

test("on desktop the reply bar sits inside the column, flush on the tab bar", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await fakeServer(page, [structuredClone(open)]);
  await page.goto("/profile/feedback/5");
  await page.waitForLoadState("networkidle");
  const input = page.getByLabel("Reply", { exact: true });
  const bar = (await input.locator("xpath=ancestor::div[contains(@class,'fixed')]").boundingBox())!;
  const nav = (await page.getByRole("navigation").boundingBox())!;
  const heading = (await page.getByRole("heading", { name: /Rest timer/ }).boundingBox())!;
  expect(bar.width).toBeLessThanOrEqual(512);
  expect(Math.abs(bar.x + bar.width / 2 - 640)).toBeLessThan(2);
  expect(heading.x).toBeGreaterThanOrEqual(bar.x);
  expect(nav.y - (bar.y + bar.height)).toBeGreaterThanOrEqual(-1);
  expect(nav.y - (bar.y + bar.height)).toBeLessThan(2);
});

// Fixed or closed: no reply box, a note and a way to send new feedback that references the old report.
for (const [status, note] of [
  ["fixed", "This feedback is marked fixed."],
  ["closed", "This feedback is closed."],
] as const) {
  test(`a ${status} thread cannot be replied to and "Still happening?" opens a follow-up`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    const items: Item[] = [{ ...structuredClone(answered), status }];
    const posted = await fakeServer(page, items);
    await page.goto("/profile/feedback/5");
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("Made it louder in the next build")).toBeVisible();
    await expect(page.getByText(note)).toBeVisible();
    await expect(page.getByLabel("Reply", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Send reply" })).toHaveCount(0);

    // Pinned in the reply bar's place, flush on the tab bar, 44px tall.
    const button = page.getByRole("link", { name: "Still happening? Send new feedback" });
    const nav = (await page.getByRole("navigation").boundingBox())!;
    const box = (await button.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.y + box.height).toBeLessThanOrEqual(nav.y);
    expect(nav.y - (box.y + box.height)).toBeLessThan(40);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    // The compose form on Profile > Feedback, prefilled with a reference to the old report.
    await button.click();
    await expect(page).toHaveURL(/\/profile\?feedback=open&followup=5$/);
    const compose = page.getByLabel("Feedback message");
    await expect(compose).toHaveValue("Follow-up to #5: ");
    await compose.press("End");
    await compose.pressSequentially("still too quiet on my phone");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("Thanks, your feedback was sent.")).toBeVisible();
    expect(posted).toEqual([{ message: "Follow-up to #5: still too quiet on my phone" }]);
    await expect(page.getByRole("list", { name: "Your feedback" }).getByRole("link")).toHaveCount(2);
  });
}

test("a reply from a stale tab to an issue closed since it loaded is refused and the bar turns into the note", async ({ page }) => {
  const items: Item[] = [structuredClone(open)];
  const posted = await fakeServer(page, items);
  await page.goto("/profile/feedback/5");
  await page.waitForLoadState("networkidle");
  // Closed elsewhere; the server refuses the reply like handleFeedbackReply does.
  await page.route("**/api/feedback/5/reply", (route) => {
    posted.push(route.request().postDataJSON());
    items[0].status = "closed";
    return route.fulfill({ status: 409, json: { error: "closed" } });
  });
  await page.getByLabel("Reply", { exact: true }).fill("Still broken");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByText("This feedback is closed.", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Reply", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Conversation" }).getByRole("listitem")).toHaveCount(2);
  expect(posted).toEqual([{ message: "Still broken" }]);
});
