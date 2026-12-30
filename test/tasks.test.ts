import { env } from "cloudflare:workers";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { Env } from "../src/env";
import { handleRequest } from "../src/index";
import { loadDashboard } from "../src/queries";
import { setDone } from "../src/tasks";

const LA = "America/Los_Angeles";
const NOW = Date.UTC(2026, 11, 28, 18); // Monday 10:00 AM in LA
const HOUR = 3_600_000;
const MIDNIGHT = Date.UTC(2026, 11, 29, 8);

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO accounts (id, provider, external_id, label) VALUES (1, 'slack', '1', 'Team'), (2, 'canvas', 'canvas', 'Canvas')"),
    env.DB.prepare(
      `INSERT INTO messages (account_id, external_id, thread_id, kind, sender, title, snippet, sent_at, needs_reply, due_at) VALUES
       (1, 'D1:1.5', 'D1', 'dm', 'Ada', 'Direct message', 'Lunch?', ?1, 1, NULL)`,
    ).bind(NOW - HOUR),
    env.DB.prepare("INSERT INTO deadlines (account_id, external_id, title, course, due_at) VALUES (2, 'assignment:7', 'Lab 4', 'Fluids', ?1)").bind(NOW + 72 * HOUR),
    env.DB.prepare("INSERT INTO events (account_id, external_id, title, starts_at, ends_at) VALUES (1, 'ev', 'Lecture', ?1, ?2)").bind(NOW + 72 * HOUR, NOW + 73 * HOUR),
  ]);
});

const load = (now = NOW) => loadDashboard(env.DB, now, LA);
/** What each part of the page lists, by ID. */
const shown = async (now = NOW) => {
  const { messages, deadlines, completed } = await load(now);
  const ids = (items: { id: string }[]) => items.map((i) => i.id);
  return {
    waiting: ids(messages), deadlines: ids(deadlines),
    completed: [...ids(completed.messages), ...ids(completed.deadlines)],
  };
};

describe("ticking and unticking", () => {
  test("a ticked task moves to completed, and back to its own section when unticked", async () => {
    await setDone(env.DB, { list: "waiting", id: "1:D1:1.5", done: true }, NOW);
    await setDone(env.DB, { list: "deadlines", id: "2:assignment:7", done: true }, NOW);
    expect(await shown()).toEqual({ waiting: [], deadlines: [], completed: ["1:D1:1.5", "2:assignment:7"] });

    await setDone(env.DB, { list: "waiting", id: "1:D1:1.5", done: false }, NOW);
    await setDone(env.DB, { list: "deadlines", id: "2:assignment:7", done: false }, NOW);
    expect(await shown()).toEqual({ waiting: ["1:D1:1.5"], deadlines: ["2:assignment:7"], completed: [] });
  });

  test("a ticked event stays in the calendar, still ticked days later, until unticked", async () => {
    const events = async (now: number) => (await load(now)).events.map(({ id, done }) => ({ id, done }));
    expect(await events(NOW)).toEqual([{ id: "1:ev", done: false }]);
    await setDone(env.DB, { list: "events", id: "1:ev", done: true }, NOW);
    expect(await events(NOW)).toEqual([{ id: "1:ev", done: true }]);
    expect(await events(NOW + 60 * HOUR)).toEqual([{ id: "1:ev", done: true }]);
    expect((await shown()).completed).toEqual([]);
    await setDone(env.DB, { list: "events", id: "1:ev", done: false }, NOW);
    expect(await events(NOW)).toEqual([{ id: "1:ev", done: false }]);
  });

  test("completed tasks stay until midnight your time, then leave without coming back", async () => {
    await setDone(env.DB, { list: "deadlines", id: "2:assignment:7", done: true }, NOW);
    expect((await shown(MIDNIGHT - 1)).completed).toEqual(["2:assignment:7"]);
    expect(await shown(MIDNIGHT)).toMatchObject({ deadlines: [], completed: [] });
  });

  test("ticking twice keeps the first time, so an old tab can't bring a task back", async () => {
    await setDone(env.DB, { list: "deadlines", id: "2:assignment:7", done: true }, NOW);
    await setDone(env.DB, { list: "deadlines", id: "2:assignment:7", done: true }, MIDNIGHT);
    expect((await shown(MIDNIGHT)).completed).toEqual([]);
  });

  test("a completed message stays listed today even after you answer it", async () => {
    await setDone(env.DB, { list: "waiting", id: "1:D1:1.5", done: true }, NOW);
    await env.DB.prepare("UPDATE messages SET needs_reply = 0").run();
    expect((await shown()).completed).toEqual(["1:D1:1.5"]);
  });

  test("a tick survives a sync that removes the task and adds it again", async () => {
    await setDone(env.DB, { list: "deadlines", id: "2:assignment:7", done: true }, NOW);
    await env.DB.prepare("DELETE FROM deadlines").run();
    await env.DB.prepare("INSERT INTO deadlines (account_id, external_id, title, course, due_at) VALUES (2, 'assignment:7', 'Lab 4', 'Fluids', ?1)").bind(NOW + HOUR).run();
    expect(await shown()).toMatchObject({ deadlines: [], completed: ["2:assignment:7"] });
  });

  test("a newer message in the same conversation is a new task", async () => {
    await setDone(env.DB, { list: "waiting", id: "1:D1:1.5", done: true }, NOW);
    await env.DB.prepare("INSERT INTO messages (account_id, external_id, thread_id, kind, sender, title, snippet, sent_at, needs_reply) VALUES (1, 'D1:9.5', 'D1', 'dm', 'Ada', 'Direct message', 'Hello?', ?1, 1)").bind(NOW).run();
    expect(await shown()).toMatchObject({ waiting: ["1:D1:9.5"], completed: ["1:D1:1.5"] });
  });

  test("important or due messages can be ticked off in whichever list they are in", async () => {
    await env.DB.prepare(
      `INSERT INTO messages (account_id, external_id, thread_id, kind, sender, title, snippet, sent_at, needs_reply, due_at) VALUES
       (1, 'C1:2.5', 'C1:2.5', 'keyword', 'Ada', '#a', 'important', ?1, 1, NULL), (1, 'C1:3.5', 'C1:3.5', 'keyword', 'Ada', '#a', 'due Friday', ?1, 1, ?2)`,
    ).bind(NOW - 2 * HOUR, NOW + 24 * HOUR).run();
    const before = { waiting: ["1:D1:1.5", "1:C1:2.5"], deadlines: ["1:C1:3.5", "2:assignment:7"], completed: [] };
    expect(await shown()).toEqual(before);
    for (const done of [true, false]) {
      await setDone(env.DB, { list: "waiting", id: "1:C1:2.5", done }, NOW);
      await setDone(env.DB, { list: "deadlines", id: "1:C1:3.5", done }, NOW);
      expect(await shown()).toEqual(done ? { waiting: ["1:D1:1.5"], deadlines: ["2:assignment:7"], completed: ["1:C1:2.5", "1:C1:3.5"] } : before);
    }
  });

  test.each([["deadlines", "1:D1:1.5"], ["waiting", "1:nope"], ["waiting", "2:assignment:7"], ["deadlines", "nonsense"], ["waiting", "1:ev"], ["events", "1:D1:1.5"]] as const)(
    "nothing is saved for %s %s, which isn't a task there", async (list, id) => {
      await setDone(env.DB, { list, id, done: true }, NOW);
      expect(await env.DB.prepare("SELECT count(*) AS n FROM completions").first("n")).toBe(0);
    });
});

describe("the page", () => {
  const TEAM = "team.cloudflareaccess.com";
  const priv: Env = { MODE: "private", TIME_ZONE: LA, DB: env.DB, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: "aud", ALLOWED_EMAIL: "me@example.com" };
  const demo: Env = { MODE: "demo", TIME_ZONE: LA };
  const fetch = async () => { throw new Error("unexpected request"); };
  let keys: ReturnType<typeof createLocalJWKSet>;
  let login: string;
  beforeAll(async () => {
    const pair = (await generateKeyPair("RS256", { extractable: true })) as CryptoKeyPair;
    keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k", alg: "RS256" }] });
    login = await new SignJWT({ email: "me@example.com" }).setProtectedHeader({ alg: "RS256", kid: "k" })
      .setAudience("aud").setIssuer(`https://${TEAM}`).setExpirationTime("5m").sign(pair.privateKey);
  });

  const TICK = { list: "deadlines", id: "2:assignment:7", done: "1" };
  const post = (body: Record<string, string>, { site = "same-origin", auth = true, to = priv }: { site?: string | null; auth?: boolean; to?: Env } = {}) =>
    handleRequest(new Request("https://dash.test/tasks", {
      method: "POST", body: new URLSearchParams(body), redirect: "manual",
      headers: { ...(site ? { "Sec-Fetch-Site": site } : {}), ...(auth ? { "Cf-Access-Jwt-Assertion": login } : {}) },
    }), to, { keys, fetch });
  const get = (path: string, to = priv) =>
    handleRequest(new Request(`https://dash.test${path}`, { headers: { "Cf-Access-Jwt-Assertion": login } }), to, { keys, fetch });
  const saved = () => env.DB.prepare("SELECT count(*) AS n FROM completions").first("n");

  test("a tick is saved and returns you to the page, not to a section of it", async () => {
    const res = await post(TICK);
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/");
    expect(await saved()).toBe(1);
    await post({ ...TICK, done: "0" });
    expect(await saved()).toBe(0);
  });

  test("needs your login", async () => {
    expect((await post(TICK, { auth: false })).status).toBe(403);
    expect(await saved()).toBe(0);
  });

  test.each(["cross-site", "same-site", "none", null])("another website can't tick for you (%s)", async (site) => {
    expect((await post(TICK, { site })).status).toBe(403);
    expect(await saved()).toBe(0);
  });

  test.each([{}, { ...TICK, list: "other" }, { ...TICK, done: "maybe" }])("refuses a malformed request %#", async (body) => {
    expect((await post(body as Record<string, string>)).status).toBe(400);
  });

  test("forms may go only to the dashboard, or to its login when that has expired", async () => {
    expect((await get("/")).headers.get("Content-Security-Policy")).toContain(`form-action 'self' https://${TEAM};`);
    expect((await get("/", demo)).headers.get("Content-Security-Policy")).toContain("form-action 'self';");
  });

  test("coming back from the login page leads to the dashboard", async () => {
    const res = await get("/tasks");
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/");
  });

  test("the demo keeps ticks in the address only, and saves nothing", async () => {
    const before = await (await get("/", demo)).text();
    expect(before).not.toContain('id="completed"');
    const id = /name="done" value="(m[^"]+)"/.exec(before)![1]!;
    const after = await (await get(`/?done=${id},unknown`, demo)).text();
    expect(after).toContain('id="completed"');
    expect(after).not.toContain("unknown");
    expect((await post(TICK, { to: { ...demo, DB: env.DB } })).status).toBe(404);
    expect(await saved()).toBe(0);
  });
});
