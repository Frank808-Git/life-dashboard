import { recordSync } from "./accounts";
import { required, SetupError, type Env } from "./env";
import type { Fetch } from "./google";

const DAY = 86_400_000;
/** Missing work stays listed as overdue for this long. */
const PAST = 14 * DAY;
/** Further ahead than the page shows, so a few days of failed syncs still leave it full. */
const AHEAD = 21 * DAY;
const MAX_PAGES = 10;
const TIMEOUT = 10_000;

interface PlannerItem {
  plannable_type: string;
  plannable_id: number | string;
  context_name?: string;
  html_url?: string;
  plannable: { title?: string; due_at?: string | null };
  planner_override?: { marked_complete?: boolean } | null;
  /** False when there is nothing to hand in. */
  submissions?: false | {
    submitted?: boolean; graded?: boolean; excused?: boolean; missing?: boolean; redo_request?: boolean;
  };
}

/**
 * Copies due dates from the owner's Canvas planner. The token is a Worker secret, since it is
 * made by hand in Canvas instead of coming from a sign-in. The account row only holds the status.
 */
export async function syncCanvas(env: Env, now: number, fetch: Fetch): Promise<void> {
  if (env.MODE === "demo" || (!env.CANVAS_URL && !env.CANVAS_TOKEN)) return;
  const db = env.DB;
  if (!db) throw new Error("The DB binding is missing");

  const id = (await db.prepare(
    `INSERT INTO accounts (provider, external_id, label) VALUES ('canvas', 'canvas', 'Canvas')
     ON CONFLICT (provider, external_id) DO UPDATE SET label = excluded.label RETURNING id`,
  ).first<number>("id"))!;
  try {
    const base = baseUrl(required(env, "CANVAS_URL"));
    const items = await fetchItems(fetch, base, required(env, "CANVAS_TOKEN"), now);
    await storeDeadlines(db, id, items.filter((item) => item.plannable.due_at).map((item) => toStored(item, base)));
    await recordSync(db, id, now, []);
  } catch (error) {
    await recordSync(db, id, now, [error instanceof Error ? error.message : String(error)]);
  }
}

function baseUrl(setting: string): URL {
  const url = URL.canParse(setting) ? new URL(setting) : null;
  if (url?.protocol !== "https:") throw new SetupError("CANVAS_URL must be an address starting with https://");
  return url;
}

async function fetchItems(fetch: Fetch, base: URL, token: string, now: number): Promise<PlannerItem[]> {
  let url = new URL("/api/v1/planner/items", base);
  url.search = new URLSearchParams({
    start_date: new Date(now - PAST).toISOString(), end_date: new Date(now + AHEAD).toISOString(), per_page: "100",
  }).toString();

  const items: PlannerItem[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const response = await fetch(url.href, {
      // Canvas refuses requests that don't name their software, and Workers don't by default.
      headers: { Authorization: `Bearer ${token}`, "User-Agent": "planner-sync/1.0" },
      redirect: "manual", // following one could carry the token to another site
      signal: AbortSignal.timeout(TIMEOUT),
    });
    if (response.status === 401) throw new Error("Canvas refused the token. Create a new one in Canvas and save it as CANVAS_TOKEN (a new token is needed when the old one expires)");
    if (!response.ok) throw new Error(`Canvas request failed (${response.status})`);
    items.push(...(await response.json<PlannerItem[]>()));

    const next = /<([^>]+)>\s*;\s*rel="next"/.exec(response.headers.get("Link") ?? "")?.[1];
    if (!next) return items;
    url = new URL(next, base);
    if (url.origin !== base.origin) throw new Error("Canvas linked to its next page on another site");
  }
  // Storing a partial list would delete the deadlines that are missing from it.
  throw new Error(`Canvas has more than ${MAX_PAGES} pages of planner items`);
}

function toStored(item: PlannerItem, base: URL) {
  return {
    id: `${item.plannable_type}:${item.plannable_id}`,
    title: item.plannable.title || "(No title)",
    course: item.context_name ?? "Canvas",
    dueAt: Date.parse(item.plannable.due_at!),
    submitted: submitted(item),
    url: item.html_url ? new URL(item.html_url, base).href : null,
  };
}

/** 1 when done, 0 when Canvas says it's missing, and null when that isn't known, as for work handed in on paper. */
function submitted({ submissions, planner_override: override }: PlannerItem): 0 | 1 | null {
  if (override?.marked_complete) return 1;
  if (!submissions) return null;
  if (submissions.excused) return 1;
  if ((submissions.submitted || submissions.graded) && !submissions.redo_request) return 1;
  return submissions.missing ? 0 : null;
}

/** Makes the stored deadlines match the list, writing only rows that differ. */
async function storeDeadlines(db: D1Database, accountId: number, deadlines: ReturnType<typeof toStored>[]): Promise<void> {
  const json = JSON.stringify(deadlines);
  await db.batch([
    db.prepare(
      `DELETE FROM deadlines WHERE account_id = ?1
       AND external_id NOT IN (SELECT value ->> 'id' FROM json_each(?2))`,
    ).bind(accountId, json),
    db.prepare(
      `INSERT INTO deadlines (account_id, external_id, title, course, due_at, submitted, url)
       SELECT ?1, value ->> 'id', value ->> 'title', value ->> 'course', value ->> 'dueAt', value ->> 'submitted', value ->> 'url'
       FROM json_each(?2) WHERE true
       ON CONFLICT (account_id, external_id) DO UPDATE SET
         title = excluded.title, course = excluded.course, due_at = excluded.due_at,
         submitted = excluded.submitted, url = excluded.url
       WHERE (title, course, due_at, submitted, url) IS NOT
         (excluded.title, excluded.course, excluded.due_at, excluded.submitted, excluded.url)`,
    ).bind(accountId, json),
  ]);
}
