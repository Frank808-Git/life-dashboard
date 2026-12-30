import type { JWTVerifyGetKey } from "jose";
import { isOwner } from "./auth";
import { syncCanvas } from "./canvas";
import { accountsPage, finishGoogle, problem, startGoogle, type Reply } from "./connect";
import { demoDashboard } from "./demo";
import { SetupError, type Env } from "./env";
import type { Fetch } from "./google";
import { privacyPage, termsPage } from "./legal";
import { loadDashboard } from "./queries";
import { renderDashboard } from "./render";
import { CANVAS_CRON, GOOGLE_CRONS, SLACK_CRONS } from "./schedule";
import { syncSlack } from "./slack";
import { SCRIPT } from "./script";
import { STYLE } from "./style";
import { syncAll } from "./sync";
import { parseTick, setDone } from "./tasks";

/** Replaced in tests: Cloudflare's signing keys, and outgoing requests. */
export interface Outside {
  keys?: JWTVerifyGetKey;
  fetch: Fetch;
}

const outside: Outside = { fetch: (url, init) => fetch(url, init) };

export async function handleRequest(request: Request, env: Env, { keys, fetch }: Outside = outside): Promise<Response> {
  // Anything but exactly "demo" is private, so a typo can't make the real dashboard public.
  const demo = env.MODE === "demo";
  if (!demo && !(await isOwner(request, env, keys))) return respond({ status: 403, body: "Not allowed" }, "text/plain");

  const url = new URL(request.url);
  if (!demo && url.pathname === "/tasks" && request.method === "POST") return respond(await tick(request, env), "text/plain");
  const route = demo ? demoRoute(url, env) : privateRoute(url, request, env, fetch);
  if (!route) return respond({ status: 404, body: "Not found" }, "text/plain");
  if (request.method !== "GET" && request.method !== "HEAD") {
    return respond({ status: 405, body: "Method not allowed" }, "text/plain");
  }
  if (url.pathname === "/style.css") return respond(await route(), "text/css");
  if (url.pathname === "/app.js") return respond(await route(), "text/javascript");
  try {
    // A tick made after the login expired is sent on to the login page, which the browser must allow.
    return respond(await route(), "text/html", demo ? "'self'" : `'self' https://${env.ACCESS_TEAM_DOMAIN}`);
  } catch (error) {
    if (error instanceof SetupError) return respond(problem(500, `${error.message}.`));
    throw error;
  }
}

type Route = () => Reply | Promise<Reply>;

function demoRoute({ pathname, searchParams }: URL, env: Env): Route | undefined {
  const now = Date.now();
  switch (pathname) {
    case "/": return () => ({ status: 200, body: renderDashboard(demoDashboard(now, env.TIME_ZONE, searchParams.get("done")?.split(",")), { now, timeZone: env.TIME_ZONE, demo: true }) });
    case "/privacy": return () => ({ status: 200, body: privacyPage() });
    case "/terms": return () => ({ status: 200, body: termsPage() });
    case "/style.css": return () => ({ status: 200, body: STYLE });
    case "/app.js": return () => ({ status: 200, body: SCRIPT });
  }
}

function privateRoute(url: URL, request: Request, env: Env, fetch: Fetch): Route | undefined {
  const db = env.DB;
  if (!db) throw new Error("The DB binding is missing");
  const now = Date.now();
  switch (url.pathname) {
    case "/": return async () => ({ status: 200, body: renderDashboard(await loadDashboard(db, now, env.TIME_ZONE), { now, timeZone: env.TIME_ZONE, demo: false }) });
    case "/style.css": return () => ({ status: 200, body: STYLE });
    case "/app.js": return () => ({ status: 200, body: SCRIPT });
    // Where the login page sends you if it had expired when you ticked something.
    case "/tasks": return () => ({ status: 303, headers: { Location: "/" } });
    case "/accounts": return () => accountsPage(env, db, now);
    case "/connect/google": return () => startGoogle(url, env);
    case "/connect/google/callback": return () => finishGoogle(request, env, db, fetch);
  }
}

/** Saves one tick, then sends the page again. */
async function tick(request: Request, env: Env): Promise<Reply> {
  // Your browser sends your login along with other websites' forms too, and says where a form came from.
  if (request.headers.get("Sec-Fetch-Site") !== "same-origin") return { status: 403, body: "Not allowed" };
  const parsed = parseTick(await request.formData().catch(() => new FormData()));
  if (!parsed) return { status: 400, body: "That isn't a task" };
  if (!env.DB) throw new Error("The DB binding is missing");
  await setDone(env.DB, parsed, Date.now());
  return { status: 303, headers: { Location: "/" } };
}

function respond({ status, body, headers }: Reply, type = "text/html", formTargets = "'self'"): Response {
  return new Response(body ?? null, {
    status,
    headers: {
      "Content-Type": `${type}; charset=utf-8`,
      "Cache-Control": "private, no-store",
      "Content-Security-Policy":
        `default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src data:; base-uri 'none'; form-action ${formTargets}; frame-ancestors 'none'`,
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
}

export default {
  fetch: (request, env) => handleRequest(request, env),
  scheduled: ({ cron }, env) => {
    if (cron === CANVAS_CRON) return syncCanvas(env, Date.now(), outside.fetch);
    if (SLACK_CRONS.includes(cron)) return syncSlack(env, Date.now(), outside.fetch, SLACK_CRONS.indexOf(cron));
    return syncAll(env, Date.now(), outside.fetch, { run: Math.max(GOOGLE_CRONS.indexOf(cron), 0), of: GOOGLE_CRONS.length });
  },
} satisfies ExportedHandler<Env>;
