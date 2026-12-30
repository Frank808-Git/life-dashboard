import { expect, test, vi } from "vitest";
import { demoDashboard } from "../src/demo";
import { renderDashboard } from "../src/render";
import type { DashboardData } from "../src/types";

const LA = "America/Los_Angeles";
const NOW = Date.UTC(2026, 11, 28, 18); // Monday 10:00 AM in LA
const HOUR = 3_600_000;
const empty: DashboardData = { events: [], messages: [], deadlines: [], completed: { messages: [], deadlines: [] }, sources: [] };
const render = (data: Partial<DashboardData>, demo = false) =>
  renderDashboard({ ...empty, ...data }, { now: NOW, timeZone: LA, demo });
const message = { id: "1:m", kind: "email" as const, sender: "Sam", title: "Hello", snippet: "", sentAt: NOW, url: null };
/** The HTML of one day in the week strip. */
const day = (html: string, key: string) => html.split(`data-day="${key}"`)[1]?.split("</li><!--day-->")[0] ?? "";

test("escapes text that came from outside", () => {
  const html = render({ messages: [{ ...message, sender: "<script>x</script>", title: `"&'` }] });
  expect(html).not.toContain("<script>");
  expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
  expect(html).toContain("&quot;&amp;&#39;");
});

test("links only to https addresses", () => {
  const html = render({
    messages: [{ ...message, url: "javascript:alert(1)" }, { ...message, url: "https://mail.example/1" }],
  });
  expect(html).not.toContain("javascript:");
  expect(html).toContain('href="https://mail.example/1"');
});

test("puts an event on its local day", () => {
  const html = render({
    events: [{ id: "1:e", done: false, title: "Late lab", location: null, startsAt: Date.UTC(2026, 11, 29, 5), endsAt: Date.UTC(2026, 11, 29, 6), allDay: false, url: null }],
  });
  expect(day(html, "2026-12-28")).toContain("Late lab");
  expect(day(html, "2026-12-28")).toContain("9:00 PM");
  expect(day(html, "2026-12-29")).not.toContain("Late lab");
});

test("shows a multi-day event on every day it covers, with its end exclusive", () => {
  const html = render({
    events: [{ id: "1:e", done: false, title: "Conference", location: null, startsAt: Date.UTC(2026, 11, 29, 8), endsAt: Date.UTC(2026, 11, 31, 8), allDay: true, url: null }],
  });
  expect(day(html, "2026-12-29")).toContain("Conference");
  expect(day(html, "2026-12-30")).toContain("Conference");
  expect(day(html, "2026-12-31")).not.toContain("Conference");
});

test("marks overdue deadlines", () => {
  const html = render({ deadlines: [{ id: "1:d", title: "Lab 3", course: "C", dueAt: NOW - HOUR, url: null }] });
  expect(html).toContain("Overdue");
});

test("names a source that is failing", () => {
  const html = render({ sources: [{ label: "School mail", lastSyncedAt: null, failing: true }] });
  expect(html).toContain("School mail");
  expect(html).toMatch(/sync/i);
});

test("says so when there is nothing to do", () => {
  const html = render({});
  expect(html).toContain("Nobody is waiting on you");
  expect(html).toContain("Nothing due");
});

test("the demo is labeled as fake data and the real page is not", () => {
  expect(render({}, true)).toContain("made up");
  expect(render({}, false)).not.toContain("made up");
});

test("the demo always has upcoming content, at any hour", () => {
  for (let h = 0; h < 24; h++) {
    const now = NOW + h * HOUR;
    const data = demoDashboard(now, LA);
    expect(data.events.length).toBeGreaterThan(4);
    expect(data.events.some((e) => e.startsAt > now)).toBe(true);
    expect(data.deadlines.some((d) => d.dueAt > now)).toBe(true);
    expect(data.messages.every((m) => m.sentAt < now)).toBe(true);
    expect(new Set(data.messages.map((m) => m.kind))).toEqual(new Set(["email", "dm", "mention", "keyword"]));
  }
});

test("date formatters are reused, since creating them uses up the free plan's CPU limit", () => {
  const data = demoDashboard(NOW, LA);
  render(data, true);
  const created = vi.spyOn(Intl, "DateTimeFormat");
  render(data, true);
  demoDashboard(NOW, LA);
  expect(created).not.toHaveBeenCalled();
  created.mockRestore();
});

const lab = { id: "1:lab", title: "Lab 4", course: "Fluids", dueAt: NOW + HOUR, url: null };
/** The HTML of one section, by its id. */
const section = (html: string, id: string) => html.split(`<section id="${id}"`)[1]?.split("</section>")[0] ?? "";

test("every message and deadline has an unticked box, with important or due messages in the same list", () => {
  const html = render({ messages: [message, { ...message, id: "1:k", kind: "keyword" }], deadlines: [lab] });
  expect(section(html, "waiting")).toContain('aria-checked="false"');
  expect(section(html, "waiting")).toContain('value="1:m"');
  expect(section(html, "deadlines")).toContain('value="1:lab"');
  expect(section(html, "waiting")).toContain('value="1:k"');
  expect(html.match(/role="checkbox"/g)).toHaveLength(3);
  expect(html).not.toContain("Mentions");
  expect(html).not.toContain('id="completed"');
});

test("completed tasks are ticked, in their own section, and gone from their old one and the week", () => {
  const html = render({ completed: { messages: [{ ...message, title: "Reply to Sam" }], deadlines: [lab] } });
  const completed = section(html, "completed");
  expect(completed.match(/aria-checked="true"/g)).toHaveLength(2);
  expect(completed).toContain("Reply to Sam");
  expect(html.split("Lab 4").length).toBe(completed.split("Lab 4").length);
});

test("IDs from outside are escaped in the form", () => {
  expect(render({ messages: [{ ...message, id: '1:"><b>' }] })).not.toContain("<b>");
});

test("the dashboard refreshes itself, but the demo doesn't, which would undo its ticks", () => {
  expect(render({})).toContain('http-equiv="refresh" content="900"');
  expect(render({}, true)).not.toContain('http-equiv="refresh"');
});

const class1 = { id: "1:e", done: false, title: "Lecture", location: null, startsAt: NOW + HOUR, endsAt: NOW + 2 * HOUR, allDay: false, url: null };

test("a ticked event stays on its day, ticked, and isn't listed as completed", () => {
  const open = day(render({ events: [class1] }), "2026-12-28");
  expect(open).toContain('aria-checked="false"');
  expect(open).toContain('name="list" value="events"');
  const html = render({ events: [{ ...class1, done: true }] });
  expect(day(html, "2026-12-28")).toContain("Lecture");
  expect(day(html, "2026-12-28")).toContain('aria-checked="true"');
  expect(html).not.toContain('id="completed"');
});

test("an event that is over says when it ended, not that it is happening now", () => {
  const html = day(render({ events: [{ ...class1, startsAt: NOW - 2 * HOUR, endsAt: NOW - HOUR }] }), "2026-12-28");
  expect(html).toContain("Ended 9:00 AM");
  expect(html).not.toContain("Now");
});

test("an event over several days is ticked on all of them", () => {
  const html = render({ events: [{ ...class1, done: true, allDay: true, startsAt: Date.UTC(2026, 11, 29, 8), endsAt: Date.UTC(2026, 11, 31, 8) }] });
  expect(html.match(/aria-checked="true"/g)).toHaveLength(2);
});

test("the demo keeps ticked events and tasks together in its address", () => {
  const data = demoDashboard(NOW, LA, ["e2", "m1"]);
  expect(data.events.find((e) => e.id === "e2")?.done).toBe(true);
  expect(section(render(data, true), "deadlines")).toMatch(/name="done" value="(m1,e2|e2,m1),d1"/);
});
