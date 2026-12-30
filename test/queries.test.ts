import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import { loadDashboard } from "../src/queries";

const NOW = Date.UTC(2026, 11, 28, 18);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

beforeEach(async () => {
  await env.DB.prepare(
    "INSERT INTO accounts (id, provider, external_id, label, last_synced_at, last_error) VALUES (1, 'google', 'a', 'Personal', ?, NULL), (2, 'slack', 'b', 'Team', NULL, 'secret detail')",
  ).bind(NOW - HOUR).run();
});

const event = (id: string, start: number, end: number) =>
  env.DB.prepare("INSERT INTO events (account_id, external_id, title, starts_at, ends_at) VALUES (1, ?1, ?1, ?2, ?3)").bind(id, start, end).run();
const deadline = (id: string, due: number, submitted: number | null) =>
  env.DB.prepare("INSERT INTO deadlines (account_id, external_id, title, course, due_at, submitted) VALUES (1, ?1, ?1, 'C', ?2, ?3)").bind(id, due, submitted).run();
const message = (id: string, sent: number, needsReply: number) =>
  env.DB.prepare("INSERT INTO messages (account_id, external_id, thread_id, kind, sender, title, snippet, sent_at, needs_reply) VALUES (1, ?1, ?1, 'email', 'S', ?1, '', ?2, ?3)").bind(id, sent, needsReply).run();

test("events include all of today's, soonest first, and drop those from earlier days and distant ones", async () => {
  await event("later", NOW + DAY, NOW + DAY + HOUR);
  await event("in progress", NOW - HOUR, NOW + HOUR);
  await event("finished", NOW - 2 * HOUR, NOW - HOUR);
  await event("yesterday", NOW - DAY, NOW - DAY + HOUR);
  await event("distant", NOW + 30 * DAY, NOW + 30 * DAY + HOUR);
  const { events } = await loadDashboard(env.DB, NOW, "America/Los_Angeles");
  expect(events.map((e) => e.title)).toEqual(["finished", "in progress", "later"]);
});

test("messages show only those needing a reply, newest first", async () => {
  await message("old", NOW - DAY, 1);
  await message("new", NOW - HOUR, 1);
  await message("answered", NOW, 0);
  const { messages } = await loadDashboard(env.DB, NOW, "America/Los_Angeles");
  expect(messages.map((m) => m.title)).toEqual(["new", "old"]);
});

test("deadlines hide submitted work and keep overdue work only when it is known to be missing", async () => {
  await deadline("soon", NOW + DAY, null);
  await deadline("submitted", NOW + DAY, 1);
  await deadline("overdue", NOW - DAY, 0);
  await deadline("past, status unknown", NOW - DAY, null);
  await deadline("distant", NOW + 30 * DAY, 0);
  const { deadlines } = await loadDashboard(env.DB, NOW, "America/Los_Angeles");
  expect(deadlines.map((d) => d.title)).toEqual(["overdue", "soon"]);
});

test("sources report failure without the error text", async () => {
  const { sources } = await loadDashboard(env.DB, NOW, "America/Los_Angeles");
  expect(sources).toEqual([
    { label: "Personal", lastSyncedAt: NOW - HOUR, failing: false },
    { label: "Team", lastSyncedAt: null, failing: true },
  ]);
});
