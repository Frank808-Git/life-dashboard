import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, expect, test, vi } from "vitest";
import wrangler from "../wrangler.jsonc?raw";
import { syncCanvas } from "../src/canvas";
import { privacyPage } from "../src/legal";
import type { Env } from "../src/env";
import worker from "../src/index";
import { CANVAS_CRON } from "../src/schedule";
import { loadDashboard } from "../src/queries";

const NOW = Date.UTC(2026, 11, 28, 18);
const DAY = 86_400_000;
const BASE = "https://canvas.example.edu";
const config: Env = { MODE: "private", TIME_ZONE: "America/Los_Angeles", DB: env.DB, CANVAS_URL: `${BASE}/`, CANVAS_TOKEN: "canvas-secret" };

const NOT_DONE = { submitted: false, excused: false, graded: false, late: false, missing: false, needs_grading: false };
const item = (id: number, title: string, { due = NOW + DAY, submissions = NOT_DONE as object | false, ...more }: { due?: number | null; submissions?: object | false; [key: string]: unknown } = {}) => ({
  context_type: "Course", course_id: 1, context_name: "Statistics", plannable_id: id, plannable_type: "assignment",
  planner_override: null, submissions, html_url: `/courses/1/assignments/${id}`,
  plannable: { id, title, due_at: due === null ? null : new Date(due).toISOString() }, ...more,
});

let requests: { url: URL; init: RequestInit | undefined }[];
/** Answers with one page per argument, linked the way Canvas links them. */
const canvas = (...pages: (object[] | Response)[]) => async (input: string, init?: RequestInit) => {
  const url = new URL(input);
  requests.push({ url, init });
  const index = Number(url.searchParams.get("page") ?? 0);
  const page = pages[index] ?? [];
  if (page instanceof Response) return page.clone();
  const link = (n: number, rel: string) => `<${BASE}/api/v1/planner/items?page=${n}>; rel="${rel}"`;
  return Response.json(page, { headers: { Link: [link(index, "current"), ...(index + 1 < pages.length ? [link(index + 1, "next")] : []), link(0, "first")].join(",") } });
};

const deadlines = async (now = NOW) => (await loadDashboard(env.DB, now, "America/Los_Angeles")).deadlines;
const titles = async () => (await deadlines()).map((d) => d.title);
const account = () => env.DB.prepare("SELECT label, last_synced_at AS syncedAt, last_error AS error FROM accounts WHERE provider = 'canvas'")
  .first<{ label: string; syncedAt: number | null; error: string | null }>();

let logged: unknown[];
beforeEach(() => {
  requests = [];
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...args) => void logged.push(...args));
});

test("an assignment reaches the dashboard with its course, due date and link", async () => {
  await syncCanvas(config, NOW, canvas([item(7, "Problem set")]));
  expect(await deadlines()).toEqual([{ id: expect.stringMatching(/^\d+:assignment:7$/), title: "Problem set", course: "Statistics", dueAt: NOW + DAY, url: `${BASE}/courses/1/assignments/7` }]);
  expect(await account()).toEqual({ label: "Canvas", syncedAt: NOW, error: null });
});

test("sends the token only in a header, and asks for past and coming weeks", async () => {
  await syncCanvas(config, NOW, canvas([]));
  const { url, init } = requests[0]!;
  expect(url.origin + url.pathname).toBe(`${BASE}/api/v1/planner/items`);
  expect(url.href).not.toContain("canvas-secret");
  expect(new Headers(init!.headers).get("Authorization")).toBe("Bearer canvas-secret");
  expect(init!.method ?? "GET").toBe("GET");
  expect(new Headers(init!.headers).get("User-Agent")).toBeTruthy(); // Canvas answers 403 without one
  expect(init!.redirect).toBe("manual"); // following one could carry the token elsewhere
  expect(Date.parse(url.searchParams.get("start_date")!)).toBeLessThanOrEqual(NOW - 7 * DAY);
  expect(Date.parse(url.searchParams.get("end_date")!)).toBeGreaterThanOrEqual(NOW + 14 * DAY);
});

test.each<[string, boolean, NonNullable<Parameters<typeof item>[2]>]>([
  ["submitted", false, { submissions: { ...NOT_DONE, submitted: true } }],
  ["graded on paper", false, { submissions: { ...NOT_DONE, graded: true } }],
  ["excused", false, { submissions: { ...NOT_DONE, excused: true } }],
  ["ticked off in Canvas's planner", false, { planner_override: { marked_complete: true } }],
  ["returned to be redone", true, { submissions: { ...NOT_DONE, submitted: true, redo_request: true } }],
  ["not started", true, {}],
  ["without submission details", true, { submissions: false }],
])("upcoming work that is %s is listed: %s", async (_name, listed, more) => {
  await syncCanvas(config, NOW, canvas([item(1, "Work", more)]));
  expect(await titles()).toEqual(listed ? ["Work"] : []);
});

test("past work is overdue only when Canvas says it's missing", async () => {
  await syncCanvas(config, NOW, canvas([
    item(1, "Missing", { due: NOW - DAY, submissions: { ...NOT_DONE, missing: true } }),
    item(2, "Handed in on paper", { due: NOW - DAY }),
    item(3, "Late but done", { due: NOW - DAY, submissions: { ...NOT_DONE, submitted: true, late: true } }),
  ]));
  expect(await titles()).toEqual(["Missing"]);
});

test("quizzes and graded discussions count, and things without a due date don't", async () => {
  await syncCanvas(config, NOW, canvas([
    item(1, "Quiz", { plannable_type: "quiz" }),
    item(1, "Discussion", { plannable_type: "discussion_topic" }), // same number, different kind
    item(2, "Announcement", { plannable_type: "announcement", due: null, submissions: false }),
    item(3, "Lecture", { plannable_type: "calendar_event", plannable: { title: "Lecture", start_at: "2026-12-29T18:00:00Z" } }),
  ]));
  expect((await titles()).sort()).toEqual(["Discussion", "Quiz"]);
});

test("reads every page, and the next sync picks up changes and removals", async () => {
  await syncCanvas(config, NOW, canvas([item(1, "One")], [item(2, "Two")], [item(3, "Three")]));
  expect((await titles()).sort()).toEqual(["One", "Three", "Two"]);
  await syncCanvas(config, NOW, canvas([item(1, "Renamed")]));
  expect(await titles()).toEqual(["Renamed"]);
});

test("never sends the token to another site, even if a page link points there", async () => {
  const elsewhere = Response.json([item(1, "One")], { headers: { Link: '<https://evil.example/api?page=1>; rel="next"' } });
  await syncCanvas(config, NOW, canvas(elsewhere));
  expect(requests).toHaveLength(1);
  expect((await account())!.error).not.toBeNull();
});

test("a failure keeps the previous deadlines and is reported", async () => {
  await syncCanvas(config, NOW, canvas([item(1, "Kept")]));
  await syncCanvas(config, NOW + DAY / 24, canvas([item(2, "Partial")], new Response("", { status: 503 })));
  expect(await titles()).toEqual(["Kept"]);
  expect(await account()).toEqual({ label: "Canvas", syncedAt: NOW, error: expect.stringContaining("503") });
  await syncCanvas(config, NOW + DAY / 24, canvas([]));
  expect((await account())!.error).toBeNull();
});

test("an expired token says so, and never reaches the database or logs", async () => {
  await syncCanvas(config, NOW, canvas(Response.json({ errors: "canvas-secret" }, { status: 401 })));
  const { error } = (await account())!;
  expect(error).toMatch(/CANVAS_TOKEN.*new/i);
  expect(logged).toHaveLength(1);
  expect(error + JSON.stringify(logged)).not.toContain("canvas-secret");
});

test("does nothing until it is set up, and never in the demo", async () => {
  await syncCanvas({ ...config, CANVAS_URL: undefined, CANVAS_TOKEN: undefined }, NOW, canvas([item(1, "One")]));
  await syncCanvas({ ...config, MODE: "demo" }, NOW, canvas([item(1, "One")]));
  expect(requests).toHaveLength(0);
  expect(await account()).toBeNull();
});

test.each([
  ["a missing address", { CANVAS_URL: undefined }, "CANVAS_URL"],
  ["a missing token", { CANVAS_TOKEN: undefined }, "CANVAS_TOKEN"],
  ["an address without https", { CANVAS_URL: "http://canvas.example.edu" }, "CANVAS_URL"],
  ["something that isn't an address", { CANVAS_URL: "canvas" }, "CANVAS_URL"],
])("%s is reported by name without sending anything", async (_name, change, setting) => {
  await syncCanvas({ ...config, ...change }, NOW, canvas([]));
  expect(requests).toHaveLength(0);
  expect((await account())!.error).toContain(setting);
});

test("runs on its own schedule, apart from Google", async () => {
  expect(wrangler).toContain(`"${CANVAS_CRON}"`);
  const context = createExecutionContext();
  const { scheduled } = worker as ExportedHandler<Env>;
  // Half configured, so it stops before any network request and records why.
  await scheduled?.(createScheduledController({ scheduledTime: NOW, cron: CANVAS_CRON }), { ...config, CANVAS_TOKEN: undefined }, context);
  await waitOnExecutionContext(context);
  expect((await account())!.error).toContain("CANVAS_TOKEN");
});

test("the privacy page covers Canvas", () => {
  expect(privacyPage()).toContain("Canvas");
});
