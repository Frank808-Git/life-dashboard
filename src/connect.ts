import { decodeJwt } from "jose";
import { saveToken } from "./accounts";
import { required, type Env } from "./env";
import { exchangeCode, type Fetch } from "./google";
import { ago, escape, page } from "./html";

const CALLBACK = "/connect/google/callback";
const COOKIE = "__Host-oauth";
const COOKIE_FLAGS = "Path=/; HttpOnly; Secure; SameSite=Lax";
const FORGET_COOKIE = `${COOKIE}=; Max-Age=0; ${COOKIE_FLAGS}`;

const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events.readonly";

export interface Reply {
  status: number;
  /** An HTML page, or nothing when redirecting. */
  body?: string;
  headers?: Record<string, string>;
}

function allowedAccounts(env: Env): string[] {
  return (env.GOOGLE_ACCOUNTS ?? "").split(",").map((email) => email.trim().toLowerCase()).filter(Boolean);
}

function scopesFor(email: string, env: Env): string[] {
  return email === env.CALENDAR_ACCOUNT?.trim().toLowerCase() ? [GMAIL_SCOPE, CALENDAR_SCOPE] : [GMAIL_SCOPE];
}

export async function accountsPage(env: Env, db: D1Database, now: number): Promise<Reply> {
  const { results } = await db.prepare(
    `SELECT external_id AS email, last_synced_at AS syncedAt, last_error AS error
     FROM accounts WHERE provider = 'google' AND token IS NOT NULL`,
  ).all<{ email: string; syncedAt: number | null; error: string | null }>();
  const connected = new Map(results.map((row) => [row.email, row]));

  const { results: others } = await db.prepare(
    `SELECT provider || external_id AS key, label, last_synced_at AS syncedAt, last_error AS error
     FROM accounts WHERE provider <> 'google'`,
  ).all<{ key: string; label: string; syncedAt: number | null; error: string | null }>();
  /** A source whose token is a setting, so there is nothing to press here. */
  const source = (key: string, name: string, ready: boolean, settings: string) => {
    const row = others.find((r) => r.key === key);
    return `<li>
<p class="subject">${escape(row?.label ?? name)}</p>
<p class="where">${!ready ? `Not set up. It needs ${settings}.` : row?.syncedAt ? `Last synced ${ago(now - row.syncedAt)}.` : "Waiting for the first sync."}</p>
${row?.error ? `<p class="failing">${escape(row.error)}</p>` : ""}
</li>`;
  };

  const items = allowedAccounts(env).map((email, index) => {
    const row = connected.get(email);
    const reads = scopesFor(email, env).includes(CALENDAR_SCOPE) ? "Mail and calendar" : "Mail only";
    const synced = row?.syncedAt ? `last synced ${ago(now - row.syncedAt)}` : "waiting for the first sync";
    return `<li>
<p class="subject">${escape(email)}</p>
<p class="where">${reads}. ${row ? `Connected, ${synced}.` : "Not connected."}</p>
${row?.error ? `<p class="failing">${escape(row.error)}</p>` : ""}
<p><a class="button" href="/connect/google?account=${index}">${row ? "Reconnect" : "Connect"}</a></p>
</li>`;
  });
  const content = items.length
    ? `<ul class="items">${items.join("")}</ul>`
    : "<p>Add the email addresses you want to connect to the GOOGLE_ACCOUNTS setting, separated by commas.</p>";
  return {
    status: 200,
    body: page("Accounts", `<header><h1>Accounts</h1><p><a href="/">Back to dashboard</a></p></header>
<main class="narrow"><h2>Google</h2>
<p class="where">The dashboard can read these accounts. It can't send, change or delete anything.</p>
${content}
<h2>Other sources</h2>
<ul class="items">
${source("canvascanvas", "Canvas", Boolean(env.CANVAS_URL && env.CANVAS_TOKEN), "the CANVAS_URL and CANVAS_TOKEN settings")}
${source("slack1", "Slack 1", Boolean(env.SLACK_TOKEN_1), "the SLACK_TOKEN_1 setting")}
${source("slack2", "Slack 2", Boolean(env.SLACK_TOKEN_2), "the SLACK_TOKEN_2 setting")}
</ul></main>`),
  };
}

/** Sends the browser to Google. `account` is a position in GOOGLE_ACCOUNTS, which keeps emails out of our URLs. */
export async function startGoogle(url: URL, env: Env): Promise<Reply> {
  const account = url.searchParams.get("account") ?? "";
  const email = /^\d+$/.test(account) ? allowedAccounts(env)[Number(account)] : undefined;
  if (!email) return problem(404, "That account isn't in the GOOGLE_ACCOUNTS setting.");
  const clientId = required(env, "GOOGLE_CLIENT_ID");
  // Checked now so a missing one doesn't surface only after you've signed in.
  required(env, "GOOGLE_CLIENT_SECRET");
  required(env, "TOKEN_KEYS");

  const state = randomText();
  const verifier = randomText();
  const google = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  google.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: url.origin + CALLBACK,
    response_type: "code",
    scope: ["openid", "email", ...scopesFor(email, env)].join(" "),
    access_type: "offline",
    prompt: "consent", // without this Google leaves out the refresh token when reconnecting
    login_hint: email,
    state,
    code_challenge: await sha256(verifier),
    code_challenge_method: "S256",
  }).toString();
  return {
    status: 302,
    headers: { Location: google.href, "Set-Cookie": `${COOKIE}=${state}.${verifier}; Max-Age=600; ${COOKIE_FLAGS}` },
  };
}

/** Google sends the browser back here with a one-time code, or an error. */
export async function finishGoogle(request: Request, env: Env, db: D1Database, fetch: Fetch): Promise<Reply> {
  const url = new URL(request.url);
  const cookie = new RegExp(`(?:^|; )${COOKIE}=([\\w-]+)\\.([\\w-]+)(?:;|$)`).exec(request.headers.get("Cookie") ?? "");
  // A mismatch means this browser didn't start the sign-in, so someone may be planting their own account.
  if (!cookie || cookie[1] !== url.searchParams.get("state")) {
    return problem(400, "This sign-in has expired or was started somewhere else. Go back to accounts and connect again.");
  }
  const code = url.searchParams.get("code");
  if (!code) {
    return problem(400, url.searchParams.get("error") === "access_denied"
      ? "You canceled at Google, so nothing changed."
      : "Google didn't complete the sign-in, so nothing changed.");
  }
  try {
    const client = { clientId: required(env, "GOOGLE_CLIENT_ID"), clientSecret: required(env, "GOOGLE_CLIENT_SECRET") };
    const grant = await exchangeCode(fetch, client, { code, verifier: cookie[2]!, redirectUri: url.origin + CALLBACK });
    const email = ownerOf(grant.idToken);
    if (!allowedAccounts(env).includes(email)) throw new Error(`You signed in as ${email}, which isn't in the GOOGLE_ACCOUNTS setting.`);
    const missing = scopesFor(email, env).filter((scope) => !grant.scopes.includes(scope));
    if (missing.length) {
      const names = missing.map((scope) => (scope === GMAIL_SCOPE ? "mail" : "calendar")).join(" and ");
      throw new Error(`Google didn't give access to the ${names} of ${email}. Connect again and tick every box Google shows.`);
    }
    if (!grant.refreshToken) throw new Error("Google only gave temporary access. Connect again.");
    await saveToken(db, required(env, "TOKEN_KEYS"), { provider: "google", externalId: email, label: email }, grant.refreshToken);
  } catch (error) {
    return problem(400, error instanceof Error ? error.message : String(error));
  }
  return { status: 302, headers: { Location: "/accounts", "Set-Cookie": FORGET_COOKIE } };
}

/** The ID token came straight from Google over HTTPS, so its signature needs no separate check. */
function ownerOf(idToken: string): string {
  const { email, email_verified: verified } = decodeJwt<{ email?: string; email_verified?: boolean }>(idToken);
  if (!email || verified !== true) throw new Error("Google hasn't verified that account's email address.");
  return email.toLowerCase();
}

export function problem(status: number, message: string): Reply {
  return {
    status,
    headers: { "Set-Cookie": FORGET_COOKIE },
    body: page("Couldn't connect", `<header><h1>Couldn't connect</h1></header>
<main class="narrow"><p>${escape(message)}</p><p><a class="button" href="/accounts">Back to accounts</a></p></main>`),
  };
}

const randomText = () => base64Url(crypto.getRandomValues(new Uint8Array(32)));

async function sha256(text: string): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
