import { env } from "cloudflare:workers";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { beforeAll, beforeEach, expect, test } from "vitest";
import { loadToken, saveToken } from "../src/accounts";
import type { Env } from "../src/env";
import { handleRequest } from "../src/index";
import { syncAll } from "../src/sync";
import { fakeGoogle, type FakeGoogle } from "./fake-google";

const KEYS = `1:${btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))}`;
const config: Env = {
  MODE: "private", TIME_ZONE: "America/Los_Angeles", DB: env.DB, TOKEN_KEYS: KEYS,
  ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "aud-1", ALLOWED_EMAIL: "me@example.com",
  GOOGLE_CLIENT_ID: "client-id", GOOGLE_CLIENT_SECRET: "client-secret",
  GOOGLE_ACCOUNTS: "Me@example.com, school@example.edu", CALENDAR_ACCOUNT: "me@example.com",
};
const CALENDAR = "https://www.googleapis.com/auth/calendar.events.readonly";
const GMAIL = "https://www.googleapis.com/auth/gmail.readonly";
const me = { provider: "google" as const, externalId: "me@example.com" };
const school = { provider: "google" as const, externalId: "school@example.edu" };

let keys: ReturnType<typeof createLocalJWKSet>;
let login: string;
let google: FakeGoogle;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k", alg: "RS256" }] });
  login = await new SignJWT({ email: "me@example.com" }).setProtectedHeader({ alg: "RS256", kid: "k" })
    .setAudience("aud-1").setIssuer("https://team.cloudflareaccess.com").setExpirationTime("5m").sign(pair.privateKey);
});

/** A successful sign-in response from Google, unless something is overridden. */
const signedIn = (email = "me@example.com", more: object = {}, claims: object = {}) => () => {
  const part = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  return Response.json({
    access_token: "access-1", refresh_token: "refresh-new", scope: `openid ${GMAIL} ${CALENDAR}`,
    id_token: `${part({ alg: "RS256" })}.${part({ email, email_verified: true, ...claims })}.sig`, ...more,
  });
};

beforeEach(() => {
  google = fakeGoogle([]);
  google.code = signedIn();
});

const get = (path: string, { cookie, overrides = {}, auth = true }: { cookie?: string; overrides?: Partial<Env>; auth?: boolean } = {}) => {
  const headers = new Headers();
  if (auth) headers.set("Cf-Access-Jwt-Assertion", login);
  if (cookie) headers.set("Cookie", cookie);
  return handleRequest(new Request(`https://dash.test${path}`, { headers, redirect: "manual" }), { ...config, ...overrides }, { keys, fetch: google.fetch });
};

/** Presses Connect, and returns where Google was asked to go and the cookie that was set. */
async function start(account = 0) {
  const res = await get(`/connect/google?account=${account}`);
  const setCookie = res.headers.get("Set-Cookie") ?? "";
  const to = new URL(res.headers.get("Location") ?? "https://missing.test");
  return { res, to, setCookie, cookie: setCookie.split(";")[0]!, state: to.searchParams.get("state") ?? "" };
}

async function connect(account = 0) {
  const { cookie, state } = await start(account);
  return get(`/connect/google/callback?code=code-1&state=${state}`, { cookie });
}

test("the accounts page lists each allowed account with a way to connect it", async () => {
  const html = await (await get("/accounts")).text();
  expect(html).toContain("me@example.com");
  expect(html).toContain('href="/connect/google?account=0"');
  expect(html).toContain("school@example.edu");
  expect(html).toContain('href="/connect/google?account=1"');
  expect(html.match(/Not connected/g)).toHaveLength(2);
});

test("the accounts page shows why a sync failed", async () => {
  await saveToken(env.DB, KEYS, { ...me, label: "me@example.com" }, "old");
  await env.DB.prepare("UPDATE accounts SET last_error = 'Reconnect <now>'").run();
  const html = await (await get("/accounts")).text();
  expect(html).toContain("Reconnect &lt;now&gt;");
  expect(html.match(/Not connected/g)).toHaveLength(1);
});

test("the accounts page names the setting to fill in when no accounts are allowed", async () => {
  expect(await (await get("/accounts", { overrides: { GOOGLE_ACCOUNTS: undefined } })).text()).toContain("GOOGLE_ACCOUNTS");
});

test("the private dashboard links to the accounts page", async () => {
  expect(await (await get("/")).text()).toContain('href="/accounts"');
});

test.each(["/accounts", "/connect/google?account=0", "/connect/google/callback?code=c&state=s"])("%s needs a login", async (path) => {
  expect((await get(path, { auth: false })).status).toBe(403);
  expect(google.requests).toHaveLength(0);
});

test.each(["/accounts", "/connect/google?account=0", "/connect/google/callback?code=c&state=s"])("the demo has no %s", async (path) => {
  expect((await get(path, { overrides: { MODE: "demo" } })).status).toBe(404);
});

test("connecting sends you to Google asking for lasting, read-only access", async () => {
  const { res, to } = await start();
  expect(res.status).toBe(302);
  expect(to.origin + to.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  expect(Object.fromEntries(to.searchParams)).toMatchObject({
    client_id: "client-id", redirect_uri: "https://dash.test/connect/google/callback", response_type: "code",
    access_type: "offline", prompt: "consent", login_hint: "me@example.com", code_challenge_method: "S256",
  });
  expect(to.searchParams.get("scope")!.split(" ").sort()).toEqual(["email", CALENDAR, GMAIL, "openid"].sort());
});

test("only the calendar account is asked for its calendar", async () => {
  expect((await start(1)).to.searchParams.get("scope")).not.toContain("calendar");
});

test("the sign-in cookie is out of reach of scripts and other sites, and never repeats", async () => {
  const first = await start();
  expect(first.setCookie).toMatch(/^__Host-/);
  for (const flag of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age="]) expect(first.setCookie).toContain(flag);
  expect(first.state.length).toBeGreaterThanOrEqual(32);
  expect((await start()).state).not.toBe(first.state);
});

test("an account that isn't on the list can't be started", async () => {
  for (const account of ["2", "-1", "x", ""]) expect((await get(`/connect/google?account=${account}`)).status).toBe(404);
});

test("coming back from Google stores the encrypted token and returns to the accounts page", async () => {
  const res = await connect();
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe("/accounts");
  expect(res.headers.get("Set-Cookie")).toContain("Max-Age=0");
  expect(await loadToken(env.DB, KEYS, me)).toBe("refresh-new");
  const { results } = await env.DB.prepare("SELECT * FROM accounts").all();
  expect(JSON.stringify(results)).not.toContain("refresh-new");
});

test("the code is exchanged with proof that this browser started the sign-in", async () => {
  const { to, cookie, state } = await start();
  await get(`/connect/google/callback?code=code-1&state=${state}`, { cookie });
  const body = new URLSearchParams(String(google.requests[0]!.init!.body));
  expect(Object.fromEntries(body)).toMatchObject({
    grant_type: "authorization_code", code: "code-1", client_id: "client-id", client_secret: "client-secret",
    redirect_uri: "https://dash.test/connect/google/callback",
  });
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body.get("code_verifier")!));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  expect(to.searchParams.get("code_challenge")).toBe(challenge);
});

test("a sign-in this browser didn't start is refused before contacting Google", async () => {
  const { cookie, state } = await start();
  for (const [query, sent] of [
    [`code=c&state=${state}`, undefined], ["code=c&state=wrong", cookie], ["code=c", cookie], ["code=c&state=", "__Host-oauth=."],
  ] as const) {
    expect((await get(`/connect/google/callback?${query}`, { cookie: sent })).status).toBe(400);
  }
  expect(google.requests).toHaveLength(0);
});

test("a connected account syncs on the next run", async () => {
  await connect();
  const now = Date.UTC(2026, 11, 28, 18);
  await syncAll(config, now, google.fetch);
  expect(await env.DB.prepare("SELECT last_synced_at AS at, last_error AS error FROM accounts").first()).toEqual({ at: now, error: null });
});

test("the school account connects without calendar access", async () => {
  google.code = signedIn("School@example.edu", { scope: `openid ${GMAIL}` });
  expect((await connect(1)).status).toBe(302);
  expect(await loadToken(env.DB, KEYS, school)).toBe("refresh-new");
});

test.each([
  ["an account that isn't allowed", signedIn("stranger@example.com"), /stranger@example\.com/],
  ["an unverified email", signedIn("me@example.com", {}, { email_verified: false }), /verified/],
  ["an unticked permission", signedIn("me@example.com", { scope: `openid ${GMAIL}` }), /calendar/i],
  ["no lasting access", signedIn("me@example.com", { refresh_token: undefined }), /again/],
  ["a rejected code", () => Response.json({ error: "invalid_grant" }, { status: 400 }), /400/],
])("explains and stores nothing for %s", async (_name, response, message) => {
  google.code = response;
  const res = await connect();
  expect(res.status).toBe(400);
  expect(await res.text()).toMatch(message);
  expect(res.headers.get("Set-Cookie")).toContain("Max-Age=0");
  expect(await env.DB.prepare("SELECT count(*) AS n FROM accounts").first("n")).toBe(0);
});

test("canceling at Google says nothing changed", async () => {
  const { cookie, state } = await start();
  const res = await get(`/connect/google/callback?error=access_denied&state=${state}`, { cookie });
  expect(res.status).toBe(400);
  expect(await res.text()).toMatch(/canceled/i);
  expect(google.requests).toHaveLength(0);
});

test("a missing setting is named instead of crashing", async () => {
  const res = await get("/connect/google?account=0", { overrides: { GOOGLE_CLIENT_ID: undefined } });
  expect(res.status).toBe(500);
  expect(await res.text()).toContain("GOOGLE_CLIENT_ID");
});

test("the accounts page shows whether Canvas is set up, and its last problem", async () => {
  expect(await (await get("/accounts")).text()).toContain("CANVAS_TOKEN");
  await env.DB.prepare("INSERT INTO accounts (provider, external_id, label, last_synced_at, last_error) VALUES ('canvas', 'canvas', 'Canvas', ?, 'Canvas said <no>')").bind(Date.now()).run();
  const html = await (await get("/accounts", { overrides: { CANVAS_URL: "https://canvas.example.edu", CANVAS_TOKEN: "canvas-secret" } })).text();
  expect(html).toContain("Canvas said &lt;no&gt;");
  expect(html).toContain("Last synced just now");
  expect(html).not.toContain("canvas-secret");
});

test("the accounts page shows each Slack workspace by name", async () => {
  expect(await (await get("/accounts")).text()).toContain("SLACK_TOKEN_1");
  await env.DB.prepare("INSERT INTO accounts (provider, external_id, label, last_synced_at, last_error) VALUES ('slack', '1', 'Robotics & co', ?, NULL), ('slack', '2', 'Slack 2', NULL, 'Bad <token>')").bind(Date.now()).run();
  const html = await (await get("/accounts", { overrides: { SLACK_TOKEN_1: "slack-secret-1", SLACK_TOKEN_2: "slack-secret-2" } })).text();
  expect(html).toContain("Robotics &amp; co");
  expect(html).toContain("Bad &lt;token&gt;");
  expect(html).not.toContain("slack-secret");
});
