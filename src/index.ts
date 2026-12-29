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
import { STYLE } from "./style";
import { syncAll } from "./sync";

/** Replaced in tests: Cloudflare's signing keys, and outgoing requests. */
export interface Outside {
  keys?: JWTVerifyGetKey;
  fetch: Fetch;
}

// Every run has its own CPU limit, so each account gets a run of its own. These must match wrangler.jsonc.
/** Google accounts take turns across these, in the order they were connected. */
export const GOOGLE_CRONS = ["*/15 * * * *", "10-59/15 * * * *"];
export const CANVAS_CRON = "5-59/15 * * * *";

const outside: Outside = { fetch: (url, init) => fetch(url, init) };

export async function handleRequest(request: Request, env: Env, { keys, fetch }: Outside = outside): Promise<Response> {
  // Anything but exactly "demo" is private, so a typo can't make the real dashboard public.
  const demo = env.MODE === "demo";
  if (!demo && !(await isOwner(request, env, keys))) return respond({ status: 403, body: "Not allowed" }, "text/plain");

  const url = new URL(request.url);
  const route = demo ? demoRoute(url, env) : privateRoute(url, request, env, fetch);
  if (!route) return respond({ status: 404, body: "Not found" }, "text/plain");
  if (request.method !== "GET" && request.method !== "HEAD") {
    return respond({ status: 405, body: "Method not allowed" }, "text/plain");
  }
  if (url.pathname === "/style.css") return respond(await route(), "text/css");
  try {
    return respond(await route());
  } catch (error) {
    if (error instanceof SetupError) return respond(problem(500, `${error.message}.`));
    throw error;
  }
}

type Route = () => Reply | Promise<Reply>;

function demoRoute({ pathname }: URL, env: Env): Route | undefined {
  const now = Date.now();
  switch (pathname) {
    case "/": return () => ({ status: 200, body: renderDashboard(demoDashboard(now, env.TIME_ZONE), { now, timeZone: env.TIME_ZONE, demo: true }) });
    case "/privacy": return () => ({ status: 200, body: privacyPage() });
    case "/terms": return () => ({ status: 200, body: termsPage() });
    case "/style.css": return () => ({ status: 200, body: STYLE });
  }
}

function privateRoute(url: URL, request: Request, env: Env, fetch: Fetch): Route | undefined {
  const db = env.DB;
  if (!db) throw new Error("The DB binding is missing");
  const now = Date.now();
  switch (url.pathname) {
    case "/": return async () => ({ status: 200, body: renderDashboard(await loadDashboard(db, now), { now, timeZone: env.TIME_ZONE, demo: false }) });
    case "/style.css": return () => ({ status: 200, body: STYLE });
    case "/accounts": return () => accountsPage(env, db, now);
    case "/connect/google": return () => startGoogle(url, env);
    case "/connect/google/callback": return () => finishGoogle(request, env, db, fetch);
  }
}

function respond({ status, body, headers }: Reply, type = "text/html"): Response {
  return new Response(body ?? null, {
    status,
    headers: {
      "Content-Type": `${type}; charset=utf-8`,
      "Cache-Control": "private, no-store",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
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
    return syncAll(env, Date.now(), outside.fetch, { run: Math.max(GOOGLE_CRONS.indexOf(cron), 0), of: GOOGLE_CRONS.length });
  },
} satisfies ExportedHandler<Env>;
