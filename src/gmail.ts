import { getJson, getThreads, HttpError, type Fetch } from "./google";
import { isAutomated, isSentTo, senderName } from "./mail-rules";
import { zonedTime } from "./time";

const API = "https://gmail.googleapis.com/gmail/v1/users/me/";
/** Older mail is never stored. */
const FIRST_DAY = "2026-12-01";
/** Threads read per run. Small enough for the free plan's CPU limit and Gmail's advice of 50 per batch. */
const BATCH = 10;
const MAX_LIST_PAGES = 15;
const MAX_HISTORY_PAGES = 5;
const HEADERS = ["From", "To", "Subject", "List-Unsubscribe", "List-Id", "Precedence", "Auto-Submitted"];
/** Labels that change what we show. Others, like UNREAD, change often and don't matter. */
const RELEVANT_LABELS = ["INBOX", "TRASH", "SPAM"];
const HIDDEN_LABELS = ["DRAFT", "TRASH", "SPAM"];
const AUTOMATED_TABS = ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_UPDATES", "CATEGORY_FORUMS"];

/** Saved between runs, on the account. */
interface Cursor {
  /** Gmail's marker for the last change we know about. */
  history: string;
  /** Threads still to be read, most urgent first. */
  queue: string[];
}

interface GmailMessage {
  id: string;
  labelIds?: string[];
  internalDate: string;
  snippet?: string;
  payload?: { headers?: { name: string; value: string }[] };
}

export interface GmailThread {
  id: string;
  messages?: GmailMessage[];
}

interface LabelChange { message: { threadId: string }; labelIds: string[] }
interface HistoryPage {
  historyId: string;
  nextPageToken?: string;
  history?: {
    id: string;
    messagesAdded?: { message: { threadId: string } }[];
    messagesDeleted?: { message: { threadId: string } }[];
    labelsAdded?: LabelChange[];
    labelsRemoved?: LabelChange[];
  }[];
}

/**
 * Copies mail details, never bodies. Whether a reply is due depends on the whole thread, so a
 * change to one message means reading its thread again. The first run lists every thread, and
 * then each run works through part of that list.
 */
export async function syncMail(
  db: D1Database, fetch: Fetch, account: { id: number; email: string }, accessToken: string, timeZone: string,
): Promise<void> {
  const since = zonedTime(FIRST_DAY, 0, 0, timeZone);
  const saved = await db.prepare("SELECT cursor FROM accounts WHERE id = ?1").bind(account.id).first<string>("cursor");
  const changes = saved === null ? null : await readChanges(fetch, accessToken, JSON.parse(saved) as Cursor);
  const { history, queue } = changes ?? (await listEverything(fetch, accessToken, since));

  const batch = queue.slice(0, BATCH);
  const { threads, missing, failed } = await getThreads<GmailThread>(fetch, accessToken, batch, HEADERS);
  if (batch.length > 0 && failed.length === batch.length) {
    throw new Error(`Gmail couldn't return any of ${batch.length} threads (${failed[0]!.status})`);
  }

  const messages = threads.flatMap((thread) => toStored(thread, account.email, since));
  const cursor: Cursor = { history, queue: [...queue.slice(BATCH), ...failed.map((f) => f.id)] };
  const statements = [
    ...storeThreads(db, account.id, [...threads.map((t) => t.id), ...missing], messages),
    db.prepare("UPDATE accounts SET cursor = ?2 WHERE id = ?1").bind(account.id, JSON.stringify(cursor)),
  ];
  if (!changes) {
    statements.push(db.prepare(
      "DELETE FROM messages WHERE account_id = ?1 AND thread_id NOT IN (SELECT value FROM json_each(?2))",
    ).bind(account.id, JSON.stringify(queue)));
  }
  await db.batch(statements); // all or nothing, so the cursor never gets ahead of the messages
}

async function listEverything(fetch: Fetch, accessToken: string, since: number): Promise<Cursor> {
  // The marker comes first: a change made while listing is then read twice instead of missed.
  const { historyId } = await getJson<{ historyId: string }>(fetch, new URL(`${API}profile`), accessToken);
  const url = new URL(`${API}threads`);
  url.search = new URLSearchParams({ q: `after:${since / 1000}`, maxResults: "500", fields: "nextPageToken,threads/id" }).toString();

  const queue: string[] = [];
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const body = await getJson<{ threads?: { id: string }[]; nextPageToken?: string }>(fetch, url, accessToken);
    queue.push(...(body.threads ?? []).map((t) => t.id));
    if (!body.nextPageToken) return { history: historyId, queue };
    url.searchParams.set("pageToken", body.nextPageToken);
  }
  throw new Error(`The mailbox has more than ${MAX_LIST_PAGES * 500} threads since ${FIRST_DAY}`);
}

/** Puts changed threads at the front of the queue. Returns null when Gmail no longer has the changes. */
async function readChanges(fetch: Fetch, accessToken: string, { history, queue }: Cursor): Promise<Cursor | null> {
  const url = new URL(`${API}history`);
  url.search = new URLSearchParams({
    startHistoryId: history,
    maxResults: "500",
    fields: "historyId,nextPageToken,history(id,messagesAdded/message/threadId,messagesDeleted/message/threadId,"
      + "labelsAdded(labelIds,message/threadId),labelsRemoved(labelIds,message/threadId))",
  }).toString();

  const changed = new Set<string>();
  let reached = history;
  for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
    let body: HistoryPage;
    try {
      body = await getJson<HistoryPage>(fetch, url, accessToken);
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return null;
      throw error;
    }
    for (const record of body.history ?? []) {
      const labels = [...(record.labelsAdded ?? []), ...(record.labelsRemoved ?? [])]
        .filter((change) => change.labelIds.some((label) => RELEVANT_LABELS.includes(label)));
      for (const { message } of [...(record.messagesAdded ?? []), ...(record.messagesDeleted ?? []), ...labels]) {
        changed.add(message.threadId);
      }
      reached = record.id;
    }
    if (!body.nextPageToken) {
      reached = body.historyId;
      break;
    }
    url.searchParams.set("pageToken", body.nextPageToken);
  }
  return { history: reached, queue: [...changed, ...queue.filter((id) => !changed.has(id))] };
}

function toStored(thread: GmailThread, email: string, since: number) {
  const messages = (thread.messages ?? [])
    .filter((m) => Number(m.internalDate) >= since && !m.labelIds?.some((label) => HIDDEN_LABELS.includes(label)))
    .sort((a, b) => Number(a.internalDate) - Number(b.internalDate));

  return messages.map((message, index) => {
    const labels = message.labelIds ?? [];
    const headers = new Map((message.payload?.headers ?? []).map((h) => [h.name.toLowerCase(), h.value]));
    const from = headers.get("from") ?? "";
    const fromMe = labels.includes("SENT");
    return {
      id: message.id,
      thread: thread.id,
      sender: senderName(from),
      title: headers.get("subject") || "(No subject)",
      snippet: decodeEntities(message.snippet ?? ""),
      sentAt: Number(message.internalDate),
      fromMe,
      needsReply: index === messages.length - 1
        && !fromMe
        && labels.includes("INBOX") // archiving a thread is how you say it's dealt with
        && !labels.some((label) => AUTOMATED_TABS.includes(label))
        && isSentTo(email, headers.get("to") ?? "")
        && !isAutomated(headers),
      url: `https://mail.google.com/mail/?authuser=${encodeURIComponent(email)}#all/${thread.id}`,
    };
  });
}

/** Makes the stored messages of these threads match, writing only rows that differ. */
function storeThreads(
  db: D1Database, accountId: number, threadIds: string[], messages: ReturnType<typeof toStored>,
): D1PreparedStatement[] {
  if (threadIds.length === 0) return [];
  const json = JSON.stringify(messages);
  return [
    db.prepare(
      `DELETE FROM messages WHERE account_id = ?1
       AND thread_id IN (SELECT value FROM json_each(?2))
       AND external_id NOT IN (SELECT value ->> 'id' FROM json_each(?3))`,
    ).bind(accountId, JSON.stringify(threadIds), json),
    db.prepare(
      `INSERT INTO messages (account_id, external_id, thread_id, kind, sender, title, snippet, sent_at, from_me, needs_reply, url)
       SELECT ?1, value ->> 'id', value ->> 'thread', 'email', value ->> 'sender', value ->> 'title', value ->> 'snippet',
              value ->> 'sentAt', value ->> 'fromMe', value ->> 'needsReply', value ->> 'url'
       FROM json_each(?2) WHERE true
       ON CONFLICT (account_id, external_id) DO UPDATE SET
         thread_id = excluded.thread_id, sender = excluded.sender, title = excluded.title, snippet = excluded.snippet,
         sent_at = excluded.sent_at, from_me = excluded.from_me, needs_reply = excluded.needs_reply, url = excluded.url
       WHERE (thread_id, sender, title, snippet, sent_at, from_me, needs_reply, url) IS NOT
         (excluded.thread_id, excluded.sender, excluded.title, excluded.snippet, excluded.sent_at, excluded.from_me, excluded.needs_reply, excluded.url)`,
    ).bind(accountId, json),
  ];
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Gmail sends snippets as HTML text. The page escapes them again when it shows them. */
function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,6})|(\w+));/g, (whole, code?: string, name?: string) =>
    code ? String.fromCodePoint(Number(code)) : (ENTITIES[name!] ?? whole));
}
