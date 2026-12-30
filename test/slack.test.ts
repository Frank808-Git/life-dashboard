import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, test, vi } from "vitest";
import wrangler from "../wrangler.jsonc?raw";
import type { Env } from "../src/env";
import worker from "../src/index";
import { SLACK_CRONS } from "../src/schedule";
import { privacyPage } from "../src/legal";
import { loadDashboard } from "../src/queries";
import { syncSlack } from "../src/slack";

const NOW = Date.UTC(2026, 11, 28, 18);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const config: Env = { MODE: "private", TIME_ZONE: "America/Los_Angeles", DB: env.DB, SLACK_TOKEN_1: "slack-secret-1", SLACK_TOKEN_2: "slack-secret-2" };

const DM = { id: "D1", name: "UADA", is_im: true, is_private: true };
const GROUP = { id: "G1", name: "mpdm-a--b", is_mpim: true, is_private: true };
const JOINED = { id: "C1", name: "build", is_private: false };
const NOT_JOINED = { id: "C2", name: "random", is_private: false };
const PRIVATE = { id: "C3", name: "leads", is_private: true };

interface Options { channel?: object & { id: string }; from?: string; at?: number; thread?: number }
/** A message as Slack's search returns it. Times are written with microseconds. */
const msg = (text: string, { channel = DM, from = "ada", at = NOW - HOUR, thread }: Options = {}) => {
  const ts = (ms: number) => `${(ms / 1000).toFixed(0)}.000100`;
  return {
    type: "message", channel, user: from === "me" ? "UME" : `U${from.toUpperCase()}`, username: from, ts: ts(at), text,
    permalink: `https://team.slack.com/archives/${channel.id}/p${ts(at).replace(".", "")}${thread ? `?thread_ts=${ts(thread)}&cid=${channel.id}` : ""}`,
  };
};
type Msg = ReturnType<typeof msg>;

let all: Msg[];
let requests: { url: string; init: RequestInit | undefined; params: URLSearchParams }[];
let fail: Record<string, () => Response>;
let pageSize: number;
let logged: unknown[];

/** Answers like Slack: search matches loosely, as the real one does, so the sync has to check results itself. */
const slack = async (url: string, init?: RequestInit) => {
  const method = url.replace("https://slack.com/api/", "");
  const params = new URLSearchParams(String(init?.body ?? ""));
  requests.push({ url, init, params });
  if (fail[method]) return fail[method]!();
  if (method === "auth.test") return Response.json({ ok: true, team: "Robotics", team_id: "T1", user_id: "UME", url: "https://team.slack.com/" });
  if (method === "users.conversations") return Response.json({ ok: true, channels: [{ id: "C1" }], response_metadata: { next_cursor: "" } });
  if (method !== "search.messages") return Response.json({ ok: false, error: "unknown_method" });
  const query = params.get("query")!;
  const words = query.replace(/\bafter:\S+/, "").trim().toLowerCase();
  const isDm = (m: Msg) => "is_im" in m.channel || "is_mpim" in m.channel;
  const found = all.filter((m) =>
    words === "is:dm" ? isDm(m)
    : words === "from:<@ume>" ? m.user === "UME"
    : m.text.toLowerCase().includes(words)).sort((a, b) => Number(b.ts) - Number(a.ts));
  const page = Number(params.get("page") ?? 1);
  return Response.json({ ok: true, query, messages: {
    total: found.length, matches: found.slice((page - 1) * pageSize, page * pageSize),
    paging: { count: pageSize, total: found.length, page, pages: Math.ceil(found.length / pageSize) },
  } });
};

const sync = (now = NOW, slot = 0) => syncSlack(config, now, slack, slot);
const shown = async (now = NOW) => (await loadDashboard(env.DB, now, "America/Los_Angeles")).messages;
const snippets = async (now = NOW) => (await shown(now)).map((m) => m.snippet).sort();
const accounts = async () =>
  (await env.DB.prepare("SELECT external_id AS slot, label, last_synced_at AS syncedAt, last_error AS error FROM accounts WHERE provider = 'slack' ORDER BY 1")
    .all<{ slot: string; label: string; syncedAt: number | null; error: string | null }>()).results;

beforeEach(() => {
  all = [];
  requests = [];
  fail = {};
  pageSize = 100;
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...args) => void logged.push(...args));
});

describe("what is shown", () => {
  test("a direct message, a mention and a keyword each arrive with their kind, place and link", async () => {
    all = [
      msg("Can you check this?", { at: NOW - 3 * HOUR }),
      msg("Ping <@UME>", { channel: JOINED, from: "mina", at: NOW - 2 * HOUR }),
      msg("Waivers are important", { channel: PRIVATE, from: "theo" }),
    ];
    await sync();
    expect(await shown()).toEqual([
      { id: expect.any(String), kind: "keyword", sender: "theo", title: "#leads", snippet: "Waivers are important", sentAt: NOW - HOUR, url: all[2]!.permalink },
      { id: expect.any(String), kind: "mention", sender: "mina", title: "#build", snippet: "Ping @you", sentAt: NOW - 2 * HOUR, url: all[1]!.permalink },
      { id: expect.any(String), kind: "dm", sender: "ada", title: "Direct message", snippet: "Can you check this?", sentAt: NOW - 3 * HOUR, url: all[0]!.permalink },
    ]);
    expect(await accounts()).toEqual([{ slot: "1", label: "Robotics", syncedAt: NOW, error: null }]);
  });

  test.each([
    ["IMPORTANT: lab closed", true], ["this is important.", true], ["Due soon", true], ["*due*", true],
    ["unimportant", false], ["importantly", false], ["residue", false], ["the dues are paid", false], ["overdue", false],
  ])("keyword in %j: %s", async (text, expected) => {
    all = [msg(text, { channel: JOINED })];
    await sync();
    expect((await shown()).length > 0).toBe(expected);
  });

  test("keywords in channels you haven't joined are left out, but a mention there counts", async () => {
    all = [msg("this is important", { channel: NOT_JOINED }), msg("<@UME> hello", { channel: NOT_JOINED, at: NOW - 2 * HOUR })];
    await sync();
    expect(await snippets()).toEqual(["@you hello"]);
  });

  test("@channel and mentions of other people are not mentions of you", async () => {
    all = [msg("<!channel> hi", { channel: JOINED }), msg("<@UMEX> hi", { channel: JOINED })];
    await sync();
    expect(await shown()).toEqual([]);
  });

  test("your own messages and Slackbot's never show", async () => {
    all = [msg("this is important", { channel: JOINED, from: "me" }), { ...msg("Reminder"), user: "USLACKBOT", username: "slackbot" }];
    await sync();
    expect(await shown()).toEqual([]);
  });

  test("Slack's markup is turned into plain text", async () => {
    all = [msg("See <https://example.org/a|the plan> &amp; <https://example.org/b> in <#C9|general>, <@UBO|bo> &lt;3 <!here> <@UZED>")];
    await sync();
    expect(await snippets()).toEqual(["See the plan & https://example.org/b in #general, @bo <3 @here @someone"]);
  });

  test("long messages are cut short", async () => {
    all = [msg("a".repeat(5000))];
    await sync();
    expect((await shown())[0]!.snippet.length).toBeLessThanOrEqual(301);
  });
});

describe("what still needs an answer", () => {
  test("a conversation shows only its last message, and only if it isn't yours", async () => {
    all = [msg("first", { at: NOW - 3 * HOUR }), msg("second", { at: NOW - 2 * HOUR }), msg("group", { channel: GROUP, at: NOW - 3 * HOUR })];
    await sync();
    expect(await snippets()).toEqual(["group", "second"]);
    all.push(msg("reply", { from: "me", at: NOW - HOUR }));
    await sync(NOW + 15 * MINUTE);
    expect(await snippets()).toEqual(["group"]);
  });

  test.each<[string, boolean, Options]>([
    ["in its thread", false, { thread: NOW - 5 * HOUR }],
    ["in the channel", false, {}],
    ["in another thread", true, { thread: NOW - 9 * HOUR }],
    ["in another channel", true, { channel: PRIVATE }],
    ["before the mention", true, { at: NOW - 6 * HOUR }],
  ])("a mention you answered %s still shows: %s", async (_name, still, reply) => {
    all = [msg("<@UME>?", { channel: JOINED, at: NOW - 5 * HOUR }), msg("ok", { channel: JOINED, from: "me", ...reply })];
    await sync();
    expect((await shown()).length > 0).toBe(still);
  });

  test("a mention inside a thread is answered in that thread, not in the channel", async () => {
    const thread = NOW - 9 * HOUR;
    all = [msg("<@UME>?", { channel: JOINED, at: NOW - 5 * HOUR, thread }), msg("unrelated", { channel: JOINED, from: "me" })];
    await sync();
    expect(await shown()).toHaveLength(1);
    all.push(msg("yes", { channel: JOINED, from: "me", thread, at: NOW - 30 * MINUTE }));
    await sync(NOW + 15 * MINUTE);
    expect(await shown()).toEqual([]);
  });

  test("a mention from days ago is cleared when you answer today", async () => {
    all = [msg("<@UME>?", { channel: JOINED, at: NOW - 5 * DAY })];
    await sync();
    expect(await shown()).toHaveLength(1);
    all.push(msg("sorry, yes", { channel: JOINED, from: "me", at: NOW }));
    await sync(NOW + HOUR);
    expect(await shown()).toEqual([]);
  });

  test("keywords fade after a week, everything else after two, and old messages are erased", async () => {
    all = [
      msg("important", { channel: JOINED, at: NOW - 8 * DAY }), msg("important too", { channel: JOINED, at: NOW - 6 * DAY }),
      msg("dm", { at: NOW - 13 * DAY }), msg("<@UME> old", { channel: JOINED, at: NOW - 15 * DAY }),
    ];
    await sync();
    expect(await snippets()).toEqual(["dm", "important too"]);
    await sync(NOW + 2 * DAY);
    const { results } = await env.DB.prepare("SELECT snippet FROM messages ORDER BY sent_at").all();
    expect(results).toEqual([{ snippet: "important" }, { snippet: "important too" }]); // 10 and 8 days old; the DM is 15
    expect(await shown(NOW + 2 * DAY)).toEqual([]);
  });

  test("a recent message that was edited or deleted is corrected", async () => {
    all = [msg("important: the lab", { channel: JOINED }), msg("oops")];
    await sync();
    all = [{ ...all[0]!, text: "important: the gym" }];
    await sync(NOW + 15 * MINUTE);
    expect(await snippets()).toEqual(["important: the gym"]);
  });
});

describe("messages that name a date", () => {
  // NOW is Monday, December 28, 10:00 AM in LA.
  const FRIDAY = Date.UTC(2027, 0, 2, 7, 59);
  const deadlines = async (now = NOW) => (await loadDashboard(env.DB, now, "America/Los_Angeles")).deadlines;

  test("mentions and important or due messages become deadlines, saying who wrote and where", async () => {
    all = [
      msg("<@UME> send slides by Friday", { channel: JOINED, from: "mina" }), msg("Waivers due Friday 5pm", { channel: PRIVATE, from: "theo" }),
      msg("the report is due Friday", { from: "ada" }),
    ];
    await sync();
    expect(await shown()).toEqual([]);
    const listed = (await deadlines()).map(({ title, course, dueAt }) => ({ title, course, dueAt }));
    expect(listed).toEqual([
      { title: "Waivers due Friday 5pm", course: "theo in #leads", dueAt: Date.UTC(2027, 0, 2, 1) },
      { title: "@you send slides by Friday", course: "mina in #build", dueAt: FRIDAY },
      { title: "the report is due Friday", course: "ada in a direct message", dueAt: FRIDAY },
    ]);
  });

  test("an ordinary direct message with a date still waits for a reply", async () => {
    all = [msg("lunch on Friday?")];
    await sync();
    expect(await snippets()).toEqual(["lunch on Friday?"]);
    expect(await deadlines()).toEqual([]);
  });

  test("answering doesn't clear a deadline, and passing it does", async () => {
    all = [msg("<@UME> send slides by Friday", { channel: JOINED }), msg("will do", { channel: JOINED, from: "me", at: NOW - MINUTE })];
    await sync();
    expect(await deadlines()).toHaveLength(1);
    expect(await deadlines(FRIDAY + 1)).toEqual([]);
  });

  test("a distant deadline shows at once and is kept until it has passed", async () => {
    all = [msg("dues are due Jan 30", { channel: JOINED })];
    await sync();
    expect(await deadlines()).toHaveLength(1);
    await sync(NOW + 20 * DAY);
    expect(await deadlines(NOW + 20 * DAY)).toHaveLength(1);
    await sync(NOW + 40 * DAY);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM messages").first("n")).toBe(0);
  });

  test("editing the date moves the deadline, and removing it moves the message back", async () => {
    all = [msg("due Friday", { channel: JOINED })];
    await sync();
    all = [{ ...all[0]!, text: "due Thursday" }];
    await sync(NOW + 15 * MINUTE);
    expect((await deadlines())[0]!.dueAt).toBe(FRIDAY - DAY);
    all = [{ ...all[0]!, text: "due later" }];
    await sync(NOW + 30 * MINUTE);
    expect(await deadlines()).toEqual([]);
    expect(await snippets()).toEqual(["due later"]);
  });
});

describe("requests, limits and failures", () => {
  test("the token goes only to Slack, in a header, and only reading methods are used", async () => {
    all = [msg("important", { channel: JOINED })];
    await sync();
    expect(requests.length).toBeLessThanOrEqual(8);
    for (const { url, init } of requests) {
      expect(url).toMatch(/^https:\/\/slack\.com\/api\/(auth\.test|search\.messages|users\.conversations)$/);
      expect(new Headers(init!.headers).get("Authorization")).toBe("Bearer slack-secret-1");
      expect(String(init!.body)).not.toContain("slack-secret");
      expect(init!.redirect).toBe("manual");
    }
  });

  test("the first run looks back two weeks, and later ones only at recent days", async () => {
    await sync();
    const after = () => Date.parse(/after:(\S+)/.exec(requests.at(-1)!.params.get("query")!)![1]!);
    expect(after()).toBeLessThan(NOW - 14 * DAY);
    await sync(NOW + HOUR);
    expect(after()).toBeGreaterThan(NOW - 4 * DAY);
  });

  test("reads further pages, and stops at a limit without erasing what it didn't reach", async () => {
    all = Array.from({ length: 4 }, (_, i) => msg(`dm ${i}`, { channel: { ...DM, id: `D${i}` }, at: NOW - i * HOUR }));
    pageSize = 2;
    await sync();
    expect(await shown()).toHaveLength(4);
    pageSize = 1;
    await sync(NOW + MINUTE);
    expect(await shown()).toHaveLength(4);
  });

  test("the two workspaces use their own token and don't mix", async () => {
    all = [msg("hello")];
    await sync(NOW, 0);
    await sync(NOW, 1);
    expect(new Headers(requests.at(-1)!.init!.headers).get("Authorization")).toBe("Bearer slack-secret-2");
    expect((await accounts()).map((a) => a.slot)).toEqual(["1", "2"]);
    expect(await shown()).toHaveLength(2);
    all = [];
    await sync(NOW + MINUTE, 1);
    expect(await shown()).toHaveLength(1);
  });

  test.each([
    ["a refused token", Response.json({ ok: false, error: "token_revoked" }), /SLACK_TOKEN_1/],
    ["a missing permission", Response.json({ ok: false, error: "missing_scope", needed: "search:read" }), /search:read/],
    ["too many requests", new Response("", { status: 429 }), /429/],
    ["another error", Response.json({ ok: false, error: "fatal_error" }), /fatal_error/],
  ])("%s keeps the old messages and is reported without the token", async (_name, response, message) => {
    all = [msg("kept")];
    await sync();
    fail["search.messages"] = () => response.clone() as Response;
    await sync(NOW + HOUR);
    expect(await snippets()).toEqual(["kept"]);
    const [state] = await accounts();
    expect(state!.syncedAt).toBe(NOW);
    expect(state!.error).toMatch(message);
    expect(state!.error + JSON.stringify(logged)).not.toContain("slack-secret");
  });

  test("does nothing without a token, or in the demo", async () => {
    await syncSlack({ ...config, SLACK_TOKEN_1: undefined }, NOW, slack, 0);
    await syncSlack({ ...config, MODE: "demo" }, NOW, slack, 0);
    expect(requests).toHaveLength(0);
    expect(await accounts()).toEqual([]);
  });

  test("messages that didn't change aren't written again", async () => {
    all = [msg("same"), msg("<@UME>", { channel: JOINED })];
    await sync();
    await env.DB.batch([
      env.DB.prepare("CREATE TABLE writes (id TEXT)"),
      env.DB.prepare("CREATE TRIGGER log_update AFTER UPDATE ON messages BEGIN INSERT INTO writes VALUES (new.external_id); END"),
      env.DB.prepare("CREATE TRIGGER log_insert AFTER INSERT ON messages BEGIN INSERT INTO writes VALUES (new.external_id); END"),
    ]);
    await sync(NOW + MINUTE);
    const { results } = await env.DB.prepare("SELECT id FROM writes").all();
    await env.DB.batch(["DROP TRIGGER log_update", "DROP TRIGGER log_insert", "DROP TABLE writes"].map((q) => env.DB.prepare(q)));
    expect(results).toEqual([]);
  });
});

test("each workspace has its own schedule, and the free plan's five schedules aren't exceeded", async () => {
  expect(SLACK_CRONS).toHaveLength(2);
  for (const cron of SLACK_CRONS) expect(wrangler).toContain(`"${cron}"`);
  expect(/"crons": \[([^\]]+)\]/.exec(wrangler)![1]!.split('", "')).toHaveLength(5);
  // Without tokens the job must end quietly, and not fall through to Google's sync.
  const context = createExecutionContext();
  const { scheduled } = worker as ExportedHandler<Env>;
  await env.DB.prepare("INSERT INTO accounts (provider, external_id, label, token) VALUES ('google', 'g', 'G', 'x')").run();
  await scheduled?.(createScheduledController({ scheduledTime: NOW, cron: SLACK_CRONS[1]! }), { ...config, SLACK_TOKEN_1: undefined, SLACK_TOKEN_2: undefined }, context);
  await waitOnExecutionContext(context);
  expect(logged).toEqual([]);
});

test("the privacy page covers Slack", () => {
  expect(privacyPage()).toContain("Slack");
});
