import { expect, test, vi } from "vitest";
import { demoDashboard } from "../src/demo";
import { renderDashboard } from "../src/render";
import type { DashboardData } from "../src/types";

const LA = "America/Los_Angeles";
const NOW = Date.UTC(2026, 11, 28, 18); // Monday 10:00 AM in LA
const HOUR = 3_600_000;
const empty: DashboardData = { events: [], messages: [], deadlines: [], sources: [] };
const render = (data: Partial<DashboardData>, demo = false) =>
  renderDashboard({ ...empty, ...data }, { now: NOW, timeZone: LA, demo });
const message = { kind: "email" as const, sender: "Sam", title: "Hello", snippet: "", sentAt: NOW, url: null };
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
    events: [{ title: "Late lab", location: null, startsAt: Date.UTC(2026, 11, 29, 5), endsAt: Date.UTC(2026, 11, 29, 6), allDay: false, url: null }],
  });
  expect(day(html, "2026-12-28")).toContain("Late lab");
  expect(day(html, "2026-12-28")).toContain("9:00 PM");
  expect(day(html, "2026-12-29")).not.toContain("Late lab");
});

test("shows a multi-day event on every day it covers, with its end exclusive", () => {
  const html = render({
    events: [{ title: "Conference", location: null, startsAt: Date.UTC(2026, 11, 29, 8), endsAt: Date.UTC(2026, 11, 31, 8), allDay: true, url: null }],
  });
  expect(day(html, "2026-12-29")).toContain("Conference");
  expect(day(html, "2026-12-30")).toContain("Conference");
  expect(day(html, "2026-12-31")).not.toContain("Conference");
});

test("marks overdue deadlines", () => {
  const html = render({ deadlines: [{ title: "Lab 3", course: "C", dueAt: NOW - HOUR, url: null }] });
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
    expect(data.events.every((e) => e.endsAt > now)).toBe(true);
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
