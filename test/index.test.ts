import { env } from "cloudflare:workers";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { beforeAll, expect, test } from "vitest";
import type { Env } from "../src/env";
import { handleRequest } from "../src/index";

const TEAM = "team.cloudflareaccess.com";
const priv: Env = {
  MODE: "private", TIME_ZONE: "America/Los_Angeles", DB: env.DB,
  ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: "aud-1", ALLOWED_EMAIL: "Me@example.com",
};
const noNetwork = async () => { throw new Error("unexpected request"); };
const demo: Env = { MODE: "demo", TIME_ZONE: "America/Los_Angeles" };

let good: CryptoKeyPair;
let stranger: CryptoKeyPair;
let keys: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  good = (await generateKeyPair("RS256", { extractable: true })) as CryptoKeyPair;
  stranger = (await generateKeyPair("RS256")) as CryptoKeyPair;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(good.publicKey)), kid: "k", alg: "RS256" }] });
});

const jwt = (o: { email?: string; aud?: string; iss?: string; exp?: string; key?: CryptoKey } = {}) =>
  new SignJWT({ email: o.email ?? "me@example.com" })
    .setProtectedHeader({ alg: "RS256", kid: "k" })
    .setAudience(o.aud ?? "aud-1")
    .setIssuer(o.iss ?? `https://${TEAM}`)
    .setIssuedAt()
    .setExpirationTime(o.exp ?? "5m")
    .sign(o.key ?? good.privateKey);

const get = (e: Env, token?: string, path = "/", method = "GET") =>
  handleRequest(new Request(`https://dash.test${path}`, { method, headers: token ? { "Cf-Access-Jwt-Assertion": token } : {} }), e, { keys, fetch: noNetwork });

test("lets the owner in, ignoring email case", async () => {
  const res = await get(priv, await jwt());
  expect(res.status).toBe(200);
  expect(await res.text()).not.toContain("made up");
});

test("refuses a request without a login", async () => {
  expect((await get(priv)).status).toBe(403);
});

test.each([
  ["someone else's email", { email: "other@example.com" }],
  ["another application's login", { aud: "aud-2" }],
  ["another team's login", { iss: "https://evil.cloudflareaccess.com" }],
  ["an expired login", { exp: "-5m" }],
])("refuses %s", async (_name, options) => {
  expect((await get(priv, await jwt(options))).status).toBe(403);
});

test("refuses a login signed with the wrong key", async () => {
  expect((await get(priv, await jwt({ key: stranger.privateKey }))).status).toBe(403);
});

test.each(["ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "ALLOWED_EMAIL"] as const)("refuses everyone when %s is not set", async (name) => {
  expect((await get({ ...priv, [name]: undefined }, await jwt())).status).toBe(403);
});

test("an unrecognized mode is treated as private", async () => {
  expect((await get({ ...priv, MODE: "Demo " })).status).toBe(403);
});

test("the demo is public and needs no database or secrets", async () => {
  const res = await get(demo);
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("made up");
});

test("the demo ignores a database even if one is attached", async () => {
  await env.DB.prepare("INSERT INTO accounts (provider, external_id, label, last_error) VALUES ('google', 'a', 'REAL ACCOUNT', 'x')").run();
  expect(await (await get({ ...demo, DB: env.DB })).text()).not.toContain("REAL ACCOUNT");
});

test("the script that keeps the page still is served to the owner and in the demo", async () => {
  expect((await get(priv, undefined, "/app.js")).status).toBe(403);
  for (const res of [await get(priv, await jwt(), "/app.js"), await get(demo, undefined, "/app.js")]) {
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/javascript");
  }
  expect(await (await get(demo)).text()).toContain('<script src="/app.js"');
});

test("every page carries the app's icon, in the page's own green", async () => {
  for (const res of [await get(priv, await jwt()), await get(priv, await jwt(), "/accounts"), await get(demo), await get(demo, undefined, "/privacy")]) {
    expect(res.headers.get("Content-Security-Policy")).toContain("img-src data:;");
    const icon = /<link rel="icon" href="data:image\/svg\+xml,([^"]+)">/.exec(await res.text())?.[1] ?? "";
    const svg = decodeURIComponent(icon);
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" .*<\/svg>$/);
    const green = /--ink: (#\w+)/.exec(await (await get(demo, undefined, "/style.css")).text())![1];
    expect(svg).toContain(`fill="${green}"`);
  }
});

test("pages allow only their own script file, forbid framing, and the private one is never cached", async () => {
  const res = await get(priv, await jwt());
  const csp = res.headers.get("Content-Security-Policy") ?? "";
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("script-src 'self';");
  expect(csp).toContain("connect-src 'self';");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(res.headers.get("Cache-Control")).toBe("private, no-store");
});

test("unknown paths and methods are rejected", async () => {
  expect((await get(demo, undefined, "/nope")).status).toBe(404);
  expect((await get(demo, undefined, "/", "POST")).status).toBe(405);
});

test("the demo explains the app and links to its privacy and terms pages", async () => {
  const html = await (await get(demo)).text();
  expect(html).toContain("personal project");
  for (const path of ["/privacy", "/terms"]) {
    expect(html).toContain(`href="${path}"`);
    const res = await get(demo, undefined, path);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('href="/"');
  }
});

test("the privacy page names each Google permission and Google's data policy", async () => {
  const html = await (await get(demo, undefined, "/privacy")).text();
  expect(html).toContain("gmail.readonly");
  expect(html).toContain("calendar.events.readonly");
  expect(html).toContain("Limited Use");
});

test("the private dashboard doesn't show the demo's pages or links", async () => {
  expect((await get(priv, undefined, "/privacy")).status).toBe(403);
  expect((await get(priv, await jwt(), "/privacy")).status).toBe(404);
  expect(await (await get(priv, await jwt())).text()).not.toContain('href="/privacy"');
});
