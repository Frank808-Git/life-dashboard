import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { saveToken } from "../src/accounts";
import type { Env } from "../src/env";
import { loadDashboard } from "../src/queries";
import { syncAll } from "../src/sync";
import { fakeGoogle, type FakeGoogle, type FakeMail } from "./fake-google";

const NOW = Date.UTC(2026, 11, 28, 18);
const HOUR = 3_600_000;
const KEYS = `1:${btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))}`;
const config: Env = {
  MODE: "private", TIME_ZONE: "America/Los_Angeles", DB: env.DB, TOKEN_KEYS: KEYS,
  GOOGLE_CLIENT_ID: "client-id", GOOGLE_CLIENT_SECRET: "client-secret",
};

interface MailOptions { headers?: Record<string, string>; labels?: string[]; at?: number; snippet?: string }

const mail = (id: string, { headers = {}, labels = ["INBOX"], at = NOW - HOUR, snippet = "Are you free?" }: MailOptions = {}): FakeMail => ({
  id, labelIds: labels, internalDate: String(at), snippet,
  payload: {
    headers: Object.entries({ From: "Ada Park <ada@example.org>", To: "me@example.com", Subject: `Subject ${id}`, ...headers })
      .map(([name, value]) => ({ name, value })),
  },
});
const sent = (id: string, options: MailOptions = {}) =>
  mail(id, { labels: ["SENT"], ...options, headers: { From: "me@example.com", To: "ada@example.org", ...options.headers } });

const sync = (google: FakeGoogle, now = NOW) => syncAll(config, now, google.fetch);
const waiting = async () => (await loadDashboard(env.DB, NOW, "America/Los_Angeles")).messages;
const titles = async () => (await waiting()).map((m) => m.title).sort();
const stored = async () =>
  (await env.DB.prepare("SELECT external_id AS id FROM messages ORDER BY external_id").all<{ id: string }>()).results.map((r) => r.id);
const account = (email = "me@example.com") =>
  env.DB.prepare("SELECT last_synced_at AS syncedAt, last_error AS error FROM accounts WHERE external_id = ?")
    .bind(email).first<{ syncedAt: number | null; error: string | null }>();
const paths = (google: FakeGoogle) => google.requests.map((r) => r.url.pathname);

let google: FakeGoogle;

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  google = fakeGoogle();
  await saveToken(env.DB, KEYS, { provider: "google", externalId: "me@example.com", label: "Personal" }, "refresh-1");
});

describe("what is stored", () => {
  test("an email to you reaches the dashboard with a link to its thread", async () => {
    google.mail.threads = { t1: [mail("m1", { snippet: "It&#39;s Tom &amp; Jo &lt;3 &quot;hi&quot;" })] };
    await sync(google);
    expect(await waiting()).toEqual([{
      id: expect.stringMatching(/^\d+:m1$/), kind: "email", sender: "Ada Park", title: "Subject m1", snippet: `It's Tom & Jo <3 "hi"`, sentAt: NOW - HOUR,
      url: "https://mail.google.com/mail/?authuser=me%40example.com#all/t1",
    }]);
    expect(await account()).toEqual({ syncedAt: NOW, error: null });
  });

  test("messages from before December, drafts, spam and trash are not stored", async () => {
    google.mail.threads = {
      t1: [
        mail("november", { at: Date.UTC(2026, 11, 1, 7, 59) }), // 11:59 PM on November 30 in LA
        mail("december", { at: Date.UTC(2026, 11, 1, 8) }),
        mail("draft", { labels: ["DRAFT"] }), mail("spam", { labels: ["SPAM"] }), mail("trash", { labels: ["TRASH"] }),
      ],
    };
    await sync(google);
    expect(await stored()).toEqual(["december"]);
    const list = google.requests.find((r) => r.url.pathname.endsWith("/threads"))!;
    expect(list.url.searchParams.get("q")).toBe(`after:${Date.UTC(2026, 11, 1, 8) / 1000}`);
  });

  test("asks Gmail for headers only, never for a body", async () => {
    google.mail.threads = { t1: [mail("m1")] };
    await sync(google);
    const batch = google.requests.find((r) => r.url.pathname === "/batch/gmail/v1")!;
    const lines = String(batch.init!.body).split("\r\n").filter((l) => l.startsWith("GET "));
    expect(lines).toHaveLength(1);
    expect(new URL(lines[0]!.slice(4), "https://x").searchParams.get("format")).toBe("metadata");
    expect(new Headers(batch.init!.headers).get("Authorization")).toBe("Bearer access-1");
  });

  test.each([
    [`"Park, Ada" <ada@example.org>`, "Park, Ada"],
    ["ada@example.org", "ada@example.org"],
    ["<ada@example.org>", "ada@example.org"],
  ])("the sender %s is shown as %s", async (From, shown) => {
    google.mail.threads = { t1: [mail("m1", { headers: { From } })] };
    await sync(google);
    expect((await waiting())[0]!.sender).toBe(shown);
  });

  test("accents and emoji survive", async () => {
    google.mail.threads = { t1: [mail("m1", { headers: { From: "Zoë Núñez <z@example.org>", Subject: "Café ☕" } })] };
    await sync(google);
    expect((await waiting())[0]).toMatchObject({ sender: "Zoë Núñez", title: "Café ☕" });
  });

  test("an email without a subject still appears", async () => {
    google.mail.threads = { t1: [mail("m1", { headers: { Subject: "" } })] };
    await sync(google);
    expect(await titles()).toEqual(["(No subject)"]);
  });
});

describe("what needs a reply", () => {
  const needsReply = async (...messages: FakeMail[]) => {
    google.mail.threads = { t1: messages };
    await sync(google);
    return (await waiting()).length > 0;
  };

  test("only the last message of a thread counts", async () => {
    expect(await needsReply(mail("a", { at: NOW - 3 * HOUR }), sent("b", { at: NOW - 2 * HOUR }), mail("c"))).toBe(true);
    expect(await titles()).toEqual(["Subject c"]);
  });
  test("not when you wrote last", async () => {
    expect(await needsReply(mail("a", { at: NOW - 2 * HOUR }), sent("b"))).toBe(false);
  });
  test("an unsent draft is not a reply", async () => {
    expect(await needsReply(mail("a", { at: NOW - 2 * HOUR }), sent("b", { labels: ["DRAFT"] }))).toBe(true);
  });
  test("not after you archive it", async () => {
    expect(await needsReply(mail("a", { labels: [] }))).toBe(false);
  });

  test.each<[string, boolean, MailOptions]>([
    ["you among several recipients", true, { headers: { To: `Bo <bo@example.org>, "Me" <ME@Example.com>` } }],
    ["an address with a tag", true, { headers: { To: "me+school@example.com" } }],
    ["only copied", false, { headers: { To: "bo@example.org", Cc: "me@example.com" } }],
    ["someone with a longer address", false, { headers: { To: "not-me@example.com" } }],
    ["a newsletter", false, { headers: { "List-Unsubscribe": "<https://example.org/u>" } }],
    ["a mailing list", false, { headers: { "List-Id": "<club.example.org>" } }],
    ["bulk mail", false, { headers: { Precedence: "bulk" } }],
    ["an automatic reply", false, { headers: { "Auto-Submitted": "auto-replied" } }],
    ["mail marked as written by a person", true, { headers: { "Auto-Submitted": "no" } }],
    ["header names in another case", false, { headers: { "list-unsubscribe": "<https://example.org/u>" } }],
    ["no-reply", false, { headers: { From: "Shop <no-reply@example.org>" } }],
    ["donotreply", false, { headers: { From: "donotreply@example.org" } }],
    ["noreply with a suffix", false, { headers: { From: "noreply-orders@example.org" } }],
    ["notifications", false, { headers: { From: "Canvas <notifications@example.org>" } }],
    ["a person whose name contains those letters", true, { headers: { From: "Jo <jnoreplyson@example.org>" } }],
    ["Gmail's promotions tab", false, { labels: ["INBOX", "CATEGORY_PROMOTIONS"] }],
    ["Gmail's updates tab", false, { labels: ["INBOX", "CATEGORY_UPDATES"] }],
    ["Gmail's primary tab", true, { labels: ["INBOX", "CATEGORY_PERSONAL"] }],
  ])("%s: %s", async (_name, expected, options) => {
    expect(await needsReply(mail("a", options))).toBe(expected);
  });

  test("dots in a gmail.com address don't matter", async () => {
    await env.DB.prepare("DELETE FROM accounts").run();
    await saveToken(env.DB, KEYS, { provider: "google", externalId: "ada.park@gmail.com", label: "x" }, "refresh-1");
    expect(await needsReply(mail("a", { headers: { To: "adapark@gmail.com" } }))).toBe(true);
  });
});

describe("later syncs", () => {
  test("only changed threads are read again", async () => {
    google.mail.threads = { t1: [mail("a")], t2: [mail("b")] };
    await sync(google);
    google.requests.length = 0;
    google.mail.threads.t1!.push(sent("c", { at: NOW }));
    google.mail.history.push({ id: "101", messagesAdded: [{ message: { id: "c", threadId: "t1" } }] });
    google.mail.historyId = 101;
    await sync(google, NOW + HOUR);
    expect(await titles()).toEqual(["Subject b"]);
    const batches = google.requests.filter((r) => r.url.pathname === "/batch/gmail/v1");
    expect(batches).toHaveLength(1);
    expect(String(batches[0]!.init!.body)).not.toContain("/t2?");
    expect(paths(google)).not.toContain("/gmail/v1/users/me/threads");
  });

  test("nothing is fetched when nothing changed", async () => {
    google.mail.threads = { t1: [mail("a")] };
    await sync(google);
    google.requests.length = 0;
    await sync(google, NOW + HOUR);
    expect(paths(google)).toEqual(["/token", "/gmail/v1/users/me/history"]);
    expect(await titles()).toEqual(["Subject a"]);
  });

  test.each([
    ["archiving", "labelsRemoved", "INBOX", true],
    ["trashing", "labelsAdded", "TRASH", true],
    ["reading", "labelsRemoved", "UNREAD", false],
  ])("%s a message: refetched only if it matters", async (_name, change, label, refetched) => {
    google.mail.threads = { t1: [mail("a")] };
    await sync(google);
    google.requests.length = 0;
    google.mail.threads.t1![0]!.labelIds = [];
    google.mail.history.push({ id: "101", [change]: [{ message: { id: "a", threadId: "t1" }, labelIds: [label] }] });
    await sync(google, NOW + HOUR);
    expect(paths(google).includes("/batch/gmail/v1")).toBe(refetched);
    expect(await titles()).toEqual(refetched ? [] : ["Subject a"]);
  });

  test("messages deleted for good disappear, alone or with their thread", async () => {
    google.mail.threads = { t1: [mail("a", { at: NOW - 2 * HOUR }), mail("b")], t2: [mail("c")] };
    await sync(google);
    google.mail.threads = { t1: [google.mail.threads.t1![0]!] };
    google.mail.history.push(
      { id: "101", messagesDeleted: [{ message: { id: "b", threadId: "t1" } }] },
      { id: "102", messagesDeleted: [{ message: { id: "c", threadId: "t2" } }] },
    );
    await sync(google, NOW + HOUR);
    expect(await stored()).toEqual(["a"]);
  });

  test("reads every page of changes", async () => {
    await sync(google);
    google.mail.pageSize = 1;
    google.mail.threads = { t1: [mail("a")], t2: [mail("b")], t3: [mail("c")] };
    ["t1", "t2", "t3"].forEach((threadId, i) => google.mail.history.push({ id: String(101 + i), messagesAdded: [{ message: { id: "x", threadId } }] }));
    await sync(google, NOW + HOUR);
    expect(await titles()).toEqual(["Subject a", "Subject b", "Subject c"]);
  });

  test("a burst with too many pages of changes is finished on later runs", async () => {
    await sync(google);
    google.mail.pageSize = 1;
    for (let i = 0; i < 12; i++) {
      google.mail.threads[`t${i}`] = [mail(`m${i}`)];
      google.mail.history.push({ id: String(101 + i), messagesAdded: [{ message: { id: `m${i}`, threadId: `t${i}` } }] });
    }
    google.mail.historyId = 112;
    for (let run = 1; run <= 6; run++) await sync(google, NOW + run * HOUR);
    expect(await stored()).toHaveLength(12);
  });

  test("starts over when Gmail no longer has the changes, and drops what is gone", async () => {
    google.mail.threads = { t1: [mail("a")], t2: [mail("b")] };
    await sync(google);
    google.mail.threads = { t2: [mail("b")], t3: [mail("c")] };
    google.mail.oldestHistory = 500;
    google.mail.historyId = 600;
    await sync(google, NOW + HOUR);
    expect(await stored()).toEqual(["b", "c"]);
    expect((await account())!.error).toBeNull();
    google.requests.length = 0;
    await sync(google, NOW + 2 * HOUR);
    expect(google.requests[1]!.url.searchParams.get("startHistoryId")).toBe("600");
  });
});

describe("limits and failures", () => {
  const many = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`t${i}`, [mail(`m${i}`, { at: NOW - i * 60_000 })]]));

  test("a first import is spread over runs, newest first, with new mail ahead of the rest", async () => {
    google.mail.threads = many(70);
    google.mail.pageSize = 30;
    await sync(google);
    const first = await stored();
    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThanOrEqual(50); // Gmail's advice for one batch
    expect(first).toContain("m0");
    expect(first).not.toContain("m69");

    google.mail.threads.fresh = [mail("fresh", { at: NOW })];
    google.mail.history.push({ id: "101", messagesAdded: [{ message: { id: "fresh", threadId: "fresh" } }] });
    google.mail.historyId = 101;
    await sync(google, NOW + HOUR);
    expect(await stored()).toContain("fresh");
    for (let run = 2; run <= 10; run++) await sync(google, NOW + run * HOUR);
    expect(await stored()).toHaveLength(71);
  });

  test("one run stays under the free plan's 50 requests with two accounts", async () => {
    await saveToken(env.DB, KEYS, { provider: "google", externalId: "school@example.edu", label: "School" }, "refresh-2");
    google.mail.threads = many(300);
    await syncAll({ ...config, CALENDAR_ACCOUNT: "me@example.com" }, NOW, google.fetch);
    expect(google.requests.length).toBeLessThan(50);
  });

  test("a thread that fails is retried without holding up the others", async () => {
    google.mail.threads = { t1: [mail("a")], t2: [mail("b")] };
    google.mail.threadStatus = { t1: 429 };
    await sync(google);
    expect(await stored()).toEqual(["b"]);
    google.mail.threadStatus = {};
    await sync(google, NOW + HOUR);
    expect(await stored()).toEqual(["a", "b"]);
  });

  test("a batch where everything fails is reported, then retried", async () => {
    google.mail.threads = { t1: [mail("a")] };
    google.mail.threadStatus = { t1: 429 };
    await sync(google);
    expect((await account())!.error).toContain("429");
    google.mail.threadStatus = {};
    await sync(google, NOW + HOUR);
    expect(await titles()).toEqual(["Subject a"]);
    expect(await account()).toEqual({ syncedAt: NOW + HOUR, error: null });
  });

  test("a calendar failure doesn't stop the mail, but is still reported", async () => {
    google.pages = [new Response("", { status: 503 })];
    google.mail.threads = { t1: [mail("a")] };
    await syncAll({ ...config, CALENDAR_ACCOUNT: "me@example.com" }, NOW, google.fetch);
    expect(await titles()).toEqual(["Subject a"]);
    expect(await account()).toEqual({ syncedAt: null, error: expect.stringContaining("503") });
  });

  test("two accounts with the same message IDs don't mix", async () => {
    await saveToken(env.DB, KEYS, { provider: "google", externalId: "school@example.edu", label: "School" }, "refresh-2");
    google.mail.threads = { t1: [mail("a", { headers: { To: "me@example.com, school@example.edu" } })] };
    await sync(google);
    expect((await waiting()).map((m) => m.url).sort()).toEqual([
      "https://mail.google.com/mail/?authuser=me%40example.com#all/t1",
      "https://mail.google.com/mail/?authuser=school%40example.edu#all/t1",
    ]);
  });
});
