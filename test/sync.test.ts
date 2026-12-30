import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, expect, test, vi } from "vitest";
import { saveToken } from "../src/accounts";
import type { Env } from "../src/env";
import { loadDashboard } from "../src/queries";
import wrangler from "../wrangler.jsonc?raw";
import worker from "../src/index";
import { GOOGLE_CRONS } from "../src/schedule";
import { syncAll } from "../src/sync";
import { dateKey, zonedTime } from "../src/time";
import { fakeGoogle } from "./fake-google";

const NOW = Date.UTC(2026, 11, 28, 18); // Monday 10:00 AM in LA
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const KEYS = `1:${btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))}`;
const config: Env = {
  MODE: "private", TIME_ZONE: "America/Los_Angeles", DB: env.DB, TOKEN_KEYS: KEYS,
  GOOGLE_CLIENT_ID: "client-id", GOOGLE_CLIENT_SECRET: "client-secret", CALENDAR_ACCOUNT: "Me@example.com",
};

const timed = (id: string, summary: string, start = "2026-12-29T09:00:00-08:00", end = "2026-12-29T10:00:00-08:00", more = {}) => ({
  id, status: "confirmed", summary, htmlLink: `https://www.google.com/calendar/event?eid=${id}`,
  start: { dateTime: start, timeZone: "America/Los_Angeles" }, end: { dateTime: end, timeZone: "America/Los_Angeles" }, ...more,
});
const titles = async () => (await loadDashboard(env.DB, NOW, "America/Los_Angeles")).events.map((e) => e.title);
const account = (email: string) =>
  env.DB.prepare("SELECT last_synced_at AS syncedAt, last_error AS error FROM accounts WHERE external_id = ?")
    .bind(email).first<{ syncedAt: number | null; error: string | null }>();

let logged: unknown[] = [];

beforeEach(async () => {
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...args) => void logged.push(...args));
  await saveToken(env.DB, KEYS, { provider: "google", externalId: "me@example.com", label: "Personal" }, "refresh-1");
});

test("a timed event reaches the dashboard with its place and link", async () => {
  await syncAll(config, NOW, fakeGoogle([timed("a", "Dentist", undefined, undefined, { location: "Main St" })]).fetch);
  expect((await loadDashboard(env.DB, NOW, "America/Los_Angeles")).events).toEqual([{
    id: "1:a", done: false, title: "Dentist", location: "Main St", allDay: false, url: "https://www.google.com/calendar/event?eid=a",
    startsAt: Date.UTC(2026, 11, 29, 17), endsAt: Date.UTC(2026, 11, 29, 18),
  }]);
  expect(await account("me@example.com")).toEqual({ syncedAt: NOW, error: null });
});

test("an all-day event runs from local midnight to local midnight", async () => {
  await syncAll(config, NOW, fakeGoogle([{ id: "a", status: "confirmed", summary: "Trip", start: { date: "2026-12-30" }, end: { date: "2027-01-01" } }]).fetch);
  expect((await loadDashboard(env.DB, NOW, "America/Los_Angeles")).events[0]).toMatchObject({
    allDay: true, startsAt: Date.UTC(2026, 11, 30, 8), endsAt: Date.UTC(2027, 0, 1, 8), url: null,
  });
});

test("events without a title or a length still appear", async () => {
  await syncAll(config, NOW, fakeGoogle([timed("a", undefined as never, "2026-12-29T00:00:00-08:00", "2026-12-29T00:00:00-08:00")]).fetch);
  const [event] = (await loadDashboard(env.DB, NOW, "America/Los_Angeles")).events;
  expect(event!.title).toBe("(No title)");
  expect(event!.endsAt).toBeGreaterThan(event!.startsAt);
});

test("exchanges the stored refresh token, then reads upcoming events with the result", async () => {
  const google = fakeGoogle([]);
  await syncAll(config, NOW, google.fetch);
  const [token, list] = google.requests;
  expect(token!.init!.method).toBe("POST");
  expect(Object.fromEntries(new URLSearchParams(String(token!.init!.body)))).toEqual({
    grant_type: "refresh_token", refresh_token: "refresh-1", client_id: "client-id", client_secret: "client-secret",
  });
  expect(new Headers(list!.init!.headers).get("Authorization")).toBe("Bearer access-1");
  const query = list!.url.searchParams;
  expect(query.get("singleEvents")).toBe("true"); // repeating events arrive as separate dates
  // From the start of today, so events that have ended can still be ticked off.
  expect(Date.parse(query.get("timeMin")!)).toBe(zonedTime(dateKey(NOW, "America/Los_Angeles"), 0, 0, "America/Los_Angeles"));
  expect(Date.parse(query.get("timeMax")!)).toBeGreaterThanOrEqual(NOW + 8 * DAY);
});

test("reads every page", async () => {
  await syncAll(config, NOW, fakeGoogle([timed("a", "One")], [timed("b", "Two")], [timed("c", "Three")]).fetch);
  expect((await titles()).sort()).toEqual(["One", "Three", "Two"]);
});

test("leaves out canceled events, ones you declined, and working locations", async () => {
  await syncAll(config, NOW, fakeGoogle([
    timed("a", "Canceled", undefined, undefined, { status: "cancelled" }),
    timed("b", "Declined", undefined, undefined, { attendees: [{ self: true, responseStatus: "declined" }] }),
    timed("c", "Home office", undefined, undefined, { eventType: "workingLocation" }),
    timed("d", "Accepted", undefined, undefined, { attendees: [{ self: true, responseStatus: "accepted" }] }),
    timed("e", "Someone else declined", undefined, undefined, { attendees: [{ responseStatus: "declined" }] }),
  ]).fetch);
  expect((await titles()).sort()).toEqual(["Accepted", "Someone else declined"]);
});

test("the next sync picks up changes and removals", async () => {
  await syncAll(config, NOW, fakeGoogle([timed("a", "Old name"), timed("b", "Removed")]).fetch);
  await syncAll(config, NOW + HOUR, fakeGoogle([timed("a", "New name")]).fetch);
  expect(await titles()).toEqual(["New name"]);
});

test("an emptied calendar empties the dashboard", async () => {
  await syncAll(config, NOW, fakeGoogle([timed("a", "Removed")]).fetch);
  await syncAll(config, NOW, fakeGoogle([]).fetch);
  expect(await titles()).toEqual([]);
});

test("events belonging to another account are left alone", async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO accounts (id, provider, external_id, label) VALUES (99, 'canvas', 'x', 'Canvas')"),
    env.DB.prepare("INSERT INTO events (account_id, external_id, title, starts_at, ends_at) VALUES (99, 'a', 'Other', ?, ?)").bind(NOW, NOW + HOUR),
  ]);
  await syncAll(config, NOW, fakeGoogle([timed("a", "Mine")]).fetch);
  await syncAll(config, NOW, fakeGoogle([]).fetch);
  expect(await titles()).toEqual(["Other"]);
});

test("unchanged events are not written again, to stay within the daily write limit", async () => {
  await syncAll(config, NOW, fakeGoogle([timed("a", "Same"), timed("b", "Moves")]).fetch);
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE writes (id TEXT)"),
    env.DB.prepare("CREATE TRIGGER log_update AFTER UPDATE ON events BEGIN INSERT INTO writes VALUES (new.external_id); END"),
    env.DB.prepare("CREATE TRIGGER log_insert AFTER INSERT ON events BEGIN INSERT INTO writes VALUES (new.external_id); END"),
  ]);
  await syncAll(config, NOW, fakeGoogle([timed("a", "Same"), timed("b", "Moves", "2026-12-29T09:30:00-08:00")]).fetch);
  const { results } = await env.DB.prepare("SELECT id FROM writes").all();
  await env.DB.batch(["DROP TRIGGER log_update", "DROP TRIGGER log_insert", "DROP TABLE writes"].map((q) => env.DB.prepare(q)));
  expect(results).toEqual([{ id: "b" }]);
});

test("a failure partway keeps the previous events and is reported", async () => {
  await syncAll(config, NOW, fakeGoogle([timed("a", "Kept")]).fetch);
  await syncAll(config, NOW + HOUR, fakeGoogle([timed("b", "Partial")], new Response("oops", { status: 503 })).fetch);
  expect(await titles()).toEqual(["Kept"]);
  const state = await account("me@example.com");
  expect(state!.syncedAt).toBe(NOW);
  expect(state!.error).toContain("503");
});

test("a successful sync clears an earlier failure", async () => {
  await syncAll(config, NOW, fakeGoogle(new Response("", { status: 500 })).fetch);
  await syncAll(config, NOW + HOUR, fakeGoogle([]).fetch);
  expect(await account("me@example.com")).toEqual({ syncedAt: NOW + HOUR, error: null });
});

test("an expired sign-in says to reconnect, and no secret reaches the database or logs", async () => {
  const google = fakeGoogle([]);
  google.token = () => Response.json({ error: "invalid_grant", error_description: "echo refresh-1 client-secret" }, { status: 400 });
  await syncAll(config, NOW, google.fetch);
  const { error } = (await account("me@example.com"))!;
  expect(error).toMatch(/reconnect/i);
  expect(logged).toHaveLength(1);
  const output = error + JSON.stringify(logged);
  expect(output).not.toMatch(/refresh-1|client-secret|me@example\.com/i);
});

test("a network failure is recorded instead of crashing the job", async () => {
  await syncAll(config, NOW, async () => { throw new TypeError("network down"); });
  expect((await account("me@example.com"))!.error).toContain("network down");
});

test("missing Google settings are reported by name", async () => {
  await syncAll({ ...config, GOOGLE_CLIENT_SECRET: undefined }, NOW, fakeGoogle([]).fetch);
  expect((await account("me@example.com"))!.error).toContain("GOOGLE_CLIENT_SECRET");
});

test("only the chosen account's calendar is read", async () => {
  await saveToken(env.DB, KEYS, { provider: "google", externalId: "school@example.edu", label: "School" }, "refresh-2");
  const google = fakeGoogle([timed("a", "Mine")]);
  await syncAll(config, NOW, google.fetch);
  expect(google.requests.filter((r) => r.url.pathname.startsWith("/calendar/"))).toHaveLength(1);
  expect(await account("school@example.edu")).toEqual({ syncedAt: NOW, error: null }); // its mail still syncs
});

test("the demo never syncs, even with everything configured", async () => {
  const google = fakeGoogle([timed("a", "Mine")]);
  await syncAll({ ...config, MODE: "demo" }, NOW, google.fetch);
  expect(google.requests).toHaveLength(0);
});

test("the scheduled job runs the sync", async () => {
  // Without Google settings the sync stops before any network request, and records why.
  const context = createExecutionContext();
  const { scheduled } = worker as ExportedHandler<Env>;
  await scheduled?.(createScheduledController({ scheduledTime: NOW, cron: "*/15 * * * *" }), { ...config, GOOGLE_CLIENT_ID: undefined }, context);
  await waitOnExecutionContext(context);
  expect((await account("me@example.com"))!.error).toContain("GOOGLE_CLIENT_ID");
});

test("each Google account gets its own run, and none is left out", async () => {
  for (const name of ["b", "c"]) {
    await saveToken(env.DB, KEYS, { provider: "google", externalId: `${name}@example.com`, label: name }, "refresh");
  }
  const synced = async (at: number) =>
    (await env.DB.prepare("SELECT external_id AS email FROM accounts WHERE last_synced_at = ? ORDER BY id").bind(at).all<{ email: string }>())
      .results.map((r) => r.email);
  await syncAll(config, NOW, fakeGoogle([]).fetch, { run: 0, of: 2 });
  await syncAll(config, NOW + 1, fakeGoogle([]).fetch, { run: 1, of: 2 });
  // With more accounts than runs, they share.
  expect(await synced(NOW)).toEqual(["me@example.com", "c@example.com"]);
  expect(await synced(NOW + 1)).toEqual(["b@example.com"]);
});

test("each Google schedule handles its own share of the accounts", async () => {
  await saveToken(env.DB, KEYS, { provider: "google", externalId: "b@example.com", label: "b" }, "refresh");
  const { scheduled } = worker as ExportedHandler<Env>;
  for (const [cron, tried, untouched] of [[GOOGLE_CRONS[0]!, "me@example.com", "b@example.com"], [GOOGLE_CRONS[1]!, "b@example.com", "me@example.com"]] as const) {
    expect(wrangler).toContain(`"${cron}"`);
    await env.DB.prepare("UPDATE accounts SET last_error = NULL").run();
    const context = createExecutionContext();
    // Without Google settings the sync stops before any network request, and records why.
    await scheduled?.(createScheduledController({ scheduledTime: NOW, cron }), { ...config, GOOGLE_CLIENT_ID: undefined }, context);
    await waitOnExecutionContext(context);
    expect((await account(tried))!.error).toContain("GOOGLE_CLIENT_ID");
    expect((await account(untouched))!.error).toBeNull();
  }
});
