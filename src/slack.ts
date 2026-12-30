import { openAccount, recordSync } from "./accounts";
import { findDue } from "./due";
import type { Env } from "./env";
import type { Fetch } from "./google";
import { addDays, dateKey } from "./time";

const DAY = 86_400_000;
/** Older messages are erased, unless they name a date that is still to come. */
const KEEP = 14 * DAY;
/** Messages with a keyword and no date. They can't be answered, so they fade instead. */
const KEYWORDS_SHOWN = 7 * DAY;
/** Each run also rereads the last day, to catch edits, deletions and messages indexed late. */
const OVERLAP = DAY;
const MAX_PAGES = 3;
const MAX_TEXT = 300;
const TIMEOUT = 10_000;
const KEYWORDS = ["important", "due"];
const KEYWORD = new RegExp(`\\b(${KEYWORDS.join("|")})\\b`, "i");
const BAD_TOKEN = ["invalid_auth", "not_authed", "token_revoked", "token_expired", "account_inactive"];

interface Match {
  channel: { id: string; name?: string; is_im?: boolean; is_mpim?: boolean; is_private?: boolean };
  user?: string;
  username?: string;
  ts: string;
  text?: string;
  permalink?: string;
}

type Call = <T>(method: string, params?: Record<string, string>) => Promise<T>;

/**
 * Copies one workspace's direct messages, mentions and keyword messages, using search: reading
 * every channel instead would take a request per channel and miss replies in threads. Slack
 * calls this search "legacy", but its replacement forbids storing results.
 */
export async function syncSlack(env: Env, now: number, fetch: Fetch, slot: number): Promise<void> {
  const setting = slot === 0 ? "SLACK_TOKEN_1" : "SLACK_TOKEN_2";
  const token = env[setting];
  if (env.MODE === "demo" || !token) return;
  const db = env.DB;
  if (!db) throw new Error("The DB binding is missing");

  const account = await openAccount(db, { provider: "slack", externalId: String(slot + 1) }, `Slack ${slot + 1}`);
  try {
    const call = caller(fetch, token, setting);
    const me = await call<{ user_id: string; team: string }>("auth.test");
    await db.prepare("UPDATE accounts SET label = ?2 WHERE id = ?1 AND label <> ?2").bind(account.id, me.team).run();

    const since = Math.max(now - KEEP, (account.lastSyncedAt ?? 0) - OVERLAP);
    const { matches, complete } = await searchAll(call, me.user_id, since);
    const kept = await classify(call, matches, me.user_id, env.TIME_ZONE);
    await store(db, account.id, kept, { now, since, complete });
    await recordSync(db, account.id, now, []);
  } catch (error) {
    await recordSync(db, account.id, now, [error instanceof Error ? error.message : String(error)]);
  }
}

function caller(fetch: Fetch, token: string, setting: string): Call {
  return async <T>(method: string, params: Record<string, string> = {}) => {
    const response = await fetch(`https://slack.com/api/${method}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT),
    });
    if (!response.ok) throw new Error(`Slack request ${method} failed (${response.status})`);
    const body = await response.json<T & { ok: boolean; error?: string; needed?: string }>();
    if (body.ok) return body;
    if (BAD_TOKEN.includes(body.error ?? "")) throw new Error(`Slack refused the token (${body.error}). Reinstall the app in Slack and save the new token as ${setting}`);
    if (body.error === "missing_scope") throw new Error(`The Slack app is missing the ${body.needed} permission. Add it in Slack, reinstall the app, and save the new token as ${setting}`);
    throw new Error(`Slack request ${method} failed (${body.error})`);
  };
}

/** Runs each search, newest first. The searches overlap, so messages are keyed by ID. */
async function searchAll(call: Call, me: string, since: number): Promise<{ matches: Map<string, Match>; complete: boolean }> {
  // Slack takes whole days, leaves out the day itself, and uses its own idea of the time zone.
  const after = addDays(dateKey(since, "UTC"), -2);
  const matches = new Map<string, Match>();
  let complete = true;
  // Your own messages show which ones you have already answered.
  for (const query of ["is:dm", `<@${me}>`, ...KEYWORDS, `from:<@${me}>`]) {
    for (let page = 1; ; page++) {
      const { messages } = await call<{ messages: { matches: Match[]; paging?: { pages: number } } }>("search.messages", {
        query: `${query} after:${after}`, sort: "timestamp", sort_dir: "desc", count: "100", page: String(page),
      });
      for (const match of messages.matches) if (sentAt(match) >= since) matches.set(idOf(match), match);
      const last = messages.matches.at(-1);
      if (!last || sentAt(last) < since || page >= (messages.paging?.pages ?? 1)) break;
      if (page === MAX_PAGES) {
        complete = false;
        break;
      }
    }
  }
  return { matches, complete };
}

const sentAt = (match: Match) => Math.floor(Number(match.ts) * 1000);
const idOf = (match: Match) => `${match.channel.id}:${match.ts}`;

/** Decides what each message is. Search matches loosely, so its results are checked here. */
async function classify(call: Call, matches: Map<string, Match>, me: string, timeZone: string) {
  const rows = [...matches].flatMap(([id, match]) => {
    const { channel } = match;
    if (match.user === "USLACKBOT") return [];
    const isDm = Boolean(channel.is_im || channel.is_mpim);
    const fromMe = match.user === me;
    const raw = match.text ?? "";
    const text = plainText(raw, me);
    const kind = isDm ? "dm" : fromMe || new RegExp(`<@${me}[|>]`).test(raw) ? "mention" : KEYWORD.test(text) ? "keyword" : null;
    if (!kind) return [];
    const root = threadOf(match);
    // "Lunch on Friday?" is a question, but "the report is due Friday" is a deadline.
    const canBeDue = !fromMe && (kind !== "dm" || KEYWORD.test(text));
    return [{
      id, kind, fromMe,
      thread: isDm ? channel.id : `${channel.id}:${root}`,
      sender: match.username || "Someone",
      title: isDm ? "Direct message" : `#${channel.name ?? "channel"}`,
      snippet: fromMe ? "" : text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text,
      sentAt: sentAt(match),
      dueAt: canBeDue ? findDue(text, sentAt(match), timeZone) : null,
      url: match.permalink ?? null,
      channel,
    }];
  });

  // Search covers public channels you never joined. Their keywords would only be noise.
  const isPublic = (row: (typeof rows)[number]) => row.kind === "keyword" && !row.channel.is_private;
  if (!rows.some(isPublic)) return rows;
  const joined = await joinedChannels(call);
  return rows.filter((row) => !isPublic(row) || joined.has(row.channel.id));
}

async function joinedChannels(call: Call): Promise<Set<string>> {
  const joined = new Set<string>();
  let cursor = "";
  do {
    const body = await call<{ channels: { id: string }[]; response_metadata?: { next_cursor?: string } }>("users.conversations", {
      types: "public_channel", exclude_archived: "true", limit: "500", ...(cursor ? { cursor } : {}),
    });
    for (const { id } of body.channels) joined.add(id);
    cursor = body.response_metadata?.next_cursor ?? "";
  } while (cursor);
  return joined;
}

/** The first message of the thread this one is in, which is itself when it isn't a reply. */
function threadOf({ permalink, ts }: Match): string {
  const url = permalink && URL.canParse(permalink) ? new URL(permalink) : null;
  return url?.searchParams.get("thread_ts") ?? ts;
}

/** Turns Slack's markup, like <@U1|ada> and <https://a.example|this>, into what a reader would see. */
function plainText(text: string, me: string): string {
  return text
    .replace(/<([^<>]+)>/g, (_, inner: string) => {
      const [target = "", label] = inner.split("|");
      if (target.startsWith("@")) return target === `@${me}` ? "@you" : `@${label || "someone"}`;
      if (target.startsWith("#")) return `#${label || "channel"}`;
      if (target.startsWith("!")) return label ?? `@${target.slice(1)}`;
      return label || target;
    })
    .replace(/&(amp|lt|gt);/g, (_, name: "amp" | "lt" | "gt") => ({ amp: "&", lt: "<", gt: ">" })[name]);
}

async function store(
  db: D1Database, accountId: number, rows: Awaited<ReturnType<typeof classify>>,
  { now, since, complete }: { now: number; since: number; complete: boolean },
): Promise<void> {
  const json = JSON.stringify(rows.map(({ channel: _, ...row }) => row));
  const statements = [
    db.prepare("DELETE FROM messages WHERE account_id = ?1 AND sent_at < ?2 AND ifnull(due_at, 0) < ?3").bind(accountId, now - KEEP, now),
    db.prepare(
      `INSERT INTO messages (account_id, external_id, thread_id, kind, sender, title, snippet, sent_at, from_me, url, due_at)
       SELECT ?1, value ->> 'id', value ->> 'thread', value ->> 'kind', value ->> 'sender', value ->> 'title',
              value ->> 'snippet', value ->> 'sentAt', value ->> 'fromMe', value ->> 'url', value ->> 'dueAt'
       FROM json_each(?2) WHERE true
       ON CONFLICT (account_id, external_id) DO UPDATE SET
         thread_id = excluded.thread_id, kind = excluded.kind, sender = excluded.sender, title = excluded.title,
         snippet = excluded.snippet, url = excluded.url, due_at = excluded.due_at
       WHERE (thread_id, kind, sender, title, snippet, url, due_at) IS NOT
         (excluded.thread_id, excluded.kind, excluded.sender, excluded.title, excluded.snippet, excluded.url, excluded.due_at)`,
    ).bind(accountId, json),
  ];
  if (complete) {
    // Everything recent was read, so what is missing was deleted in Slack or no longer matches.
    statements.push(db.prepare(
      `DELETE FROM messages WHERE account_id = ?1 AND sent_at >= ?2
       AND external_id NOT IN (SELECT value ->> 'id' FROM json_each(?3))`,
    ).bind(accountId, since, json));
  }
  // A conversation waits on you when someone else wrote last. A mention waits until you answer in its
  // thread, or in the channel if neither message is a reply. An external_id is "channel:time", and a
  // message that isn't a reply is its own thread.
  statements.push(db.prepare(
    `UPDATE messages SET needs_reply = next.waiting
     FROM (
       SELECT m.external_id, CASE
         WHEN m.from_me = 1 THEN 0
         WHEN m.kind = 'keyword' THEN m.sent_at >= ?2
         WHEN m.kind = 'dm' THEN NOT EXISTS (
           SELECT 1 FROM messages r WHERE r.account_id = ?1 AND r.thread_id = m.thread_id AND r.sent_at > m.sent_at)
         ELSE NOT EXISTS (
           SELECT 1 FROM messages r WHERE r.account_id = ?1 AND r.from_me = 1 AND r.sent_at > m.sent_at
           AND (r.thread_id = m.thread_id OR (
             r.thread_id = r.external_id AND m.thread_id = m.external_id
             AND substr(r.external_id, 1, instr(r.external_id, ':')) = substr(m.external_id, 1, instr(m.external_id, ':')))))
       END AS waiting
       FROM messages m WHERE m.account_id = ?1
     ) AS next
     WHERE messages.account_id = ?1 AND messages.external_id = next.external_id AND messages.needs_reply <> next.waiting`,
  ).bind(accountId, now - KEYWORDS_SHOWN));
  await db.batch(statements);
}
