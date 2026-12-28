import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real SDK with a made-up DSN and a transport that keeps what it would send. No network.

type Item = [Record<string, unknown>, Record<string, unknown>];
let sent: Item[] = [];
const DSN = "https://key@monitoring.invalid/1";

async function load(dsn: string | null) {
  vi.resetModules();
  const Sentry = await import("@sentry/nextjs");
  Sentry.getCurrentScope().setClient(undefined);
  if (dsn) {
    const { monitoringOptions } = await import("../options");
    Sentry.init({
      ...monitoringOptions(dsn),
      enableOpenTelemetrySetup: false,
      enableRuntimeChannelInjection: false,
      transport: () => ({
        send: async (envelope: unknown) => {
          sent.push(...(envelope as [unknown, Item[]])[1]);
          return {};
        },
        flush: async () => true,
      }),
    });
  }
  return { Sentry, ...(await import("../report")), ...(await import("../server")) };
}
const events = () => sent.filter(([h]) => h.type === "event").map(([, body]) => body);
const checkIns = () => sent.filter(([h]) => h.type === "check_in").map(([, body]) => body);

beforeEach(() => {
  sent = [];
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  (await import("@sentry/nextjs")).getCurrentScope().setClient(undefined);
});

describe("without a DSN", () => {
  it("sends nothing and still runs the job", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", " ");
    const m = await load(null);
    await import("../../../sentry.server.config");
    expect(m.Sentry.getClient()).toBeUndefined();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    m.reportFailure("cron", { job: "plateaus" }, new Error("x"));
    m.reportCrash(new Error("x"));
    expect(await m.monitorReminders(async () => 7)).toBe(7);
    await m.flushReports();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe("with a DSN", () => {
  it("sends a failure with names and counts only", async () => {
    const m = await load(DSN);
    m.Sentry.setUser({ email: "me@example.com" });
    m.reportFailure("push", { job: "reminders", failed: 2 });
    await m.flushReports();
    m.Sentry.setUser(null);
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ message: "Reminder pushes failed", level: "error", tags: { kind: "push", job: "reminders", failed: 2 }, fingerprint: ["push", "reminders"] });
    expect(JSON.stringify(sent)).not.toContain("me@example.com");
  });

  it("sends an error's type and stack but not its message, cause, console output or local values", async () => {
    const m = await load(DSN);
    console.debug("chicken in the console");
    const meal = "chicken" + " 200g";
    m.reportFailure("cron", { job: "plateaus" }, new RangeError(`bad ${meal}`, { cause: new Error(meal) }));
    await m.flushReports();
    const values = (events()[0].exception as { values: { type: string; value: string; stacktrace?: { frames: unknown[] } }[] }).values;
    expect(values.map((v) => v.value)).toEqual(values.map(() => "[removed]"));
    expect(values.map((v) => v.type)).toContain("RangeError");
    expect(values.some((v) => (v.stacktrace?.frames.length ?? 0) > 0)).toBe(true);
    expect(JSON.stringify(sent)).not.toContain("chicken");
  });

  it("sends the same failure once an hour, and a different one at once", async () => {
    const m = await load(DSN);
    vi.useFakeTimers({ toFake: ["Date"] });
    m.reportFailure("sync", { table: "sets", code: "23503" });
    m.reportFailure("sync", { table: "sets", code: "23503" });
    m.reportFailure("sync", { table: "meals", code: "23503" });
    vi.setSystemTime(Date.now() + 61 * 60_000);
    m.reportFailure("sync", { table: "sets", code: "23503" });
    vi.useRealTimers();
    await m.flushReports();
    expect(events().map((e) => (e.tags as { table: string }).table)).toEqual(["sets", "meals", "sets"]);
  });

  it("reports a crashed screen, but not a server error a second time", async () => {
    const m = await load(DSN);
    m.reportCrash(Object.assign(new Error("server"), { digest: "123" }));
    m.reportCrash(new TypeError("a.map is not a function"));
    await m.flushReports();
    expect(events()).toHaveLength(1);
  });

  it("checks in for the reminder job on the 5-minute schedule", async () => {
    const m = await load(DSN);
    expect(await m.monitorReminders(async () => "done")).toBe("done");
    await expect(m.monitorReminders(async () => Promise.reject(new Error("down")))).rejects.toThrow("down");
    await m.flushReports();
    expect(checkIns().map((c) => [c.monitor_slug, c.status])).toEqual([
      ["reminders", "in_progress"],
      ["reminders", "ok"],
      ["reminders", "in_progress"],
      ["reminders", "error"],
    ]);
    expect(checkIns()[0].monitor_config).toMatchObject({ schedule: { type: "crontab", value: "*/5 * * * *" }, failure_issue_threshold: 3 });
  });

  it("collects no request data, sessions, console or traces", async () => {
    const { Sentry } = await load(DSN);
    const client = Sentry.getClient()!;
    for (const name of ["Console", "LocalVariables", "LocalVariablesAsync", "RequestData", "ProcessSession"]) {
      expect(client.getIntegrationByName(name)).toBeUndefined();
    }
    expect(client.getOptions().tracesSampleRate).toBeUndefined();
    expect(client.getOptions().tracePropagationTargets).toEqual([]);
  });

  it("a broken SDK never breaks the caller", async () => {
    const m = await load(DSN);
    vi.spyOn(m.Sentry.getClient()!, "captureMessage").mockImplementation(() => {
      throw new Error("sdk");
    });
    vi.spyOn(m.Sentry.getClient()!, "flush").mockRejectedValue(new Error("sdk"));
    expect(() => m.reportFailure("ai", { feature: "summary", reason: "error" })).not.toThrow();
    await expect(m.flushReports()).resolves.toBeUndefined();
  });
});
