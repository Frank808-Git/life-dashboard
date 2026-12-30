import { expect, test } from "vitest";
import { findDue } from "../src/due";
import { formatter } from "../src/time";

const LA = "America/Los_Angeles";
const SENT = Date.UTC(2026, 11, 29, 18); // Tuesday, December 29, 10:00 AM in LA
const read = (text: string, sentAt = SENT) => {
  const due = findDue(text, sentAt, LA);
  return due === null ? null : formatter(LA, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(due);
};

test.each([
  ["Waivers are due today", "12/29/2026, 23:59"],
  ["due tonight!", "12/29/2026, 23:59"],
  ["IMPORTANT: forms by EOD", "12/29/2026, 23:59"],
  ["Due tomorrow", "12/30/2026, 23:59"],
  ["due Thursday", "12/31/2026, 23:59"],
  ["due thurs", "12/31/2026, 23:59"],
  ["due Tuesday", "12/29/2026, 23:59"],
  ["due next Tuesday", "01/05/2027, 23:59"],
  ["due next Friday", "01/08/2027, 23:59"],
  ["due Jan 5", "01/05/2027, 23:59"],
  ["due January 5th, 2027", "01/05/2027, 23:59"],
  ["due 5 January", "01/05/2027, 23:59"],
  ["due 1/5", "01/05/2027, 23:59"],
  ["due 1/5/27", "01/05/2027, 23:59"],
  ["due 2027-01-05", "01/05/2027, 23:59"],
  ["due Friday, Jan 8", "01/08/2027, 23:59"],
  ["due Friday 1/8", "01/08/2027, 23:59"],
])("a date in %j", (text, expected) => {
  expect(read(text)).toBe(expected);
});

test.each([
  ["due Friday at 5pm", "01/01/2027, 17:00"],
  ["due Friday by 5:30 PM", "01/01/2027, 17:30"],
  ["due by 9 a.m. Friday", "01/01/2027, 09:00"],
  ["due Jan 5 17:15", "01/05/2027, 17:15"],
  ["due Friday at 5:30", "01/01/2027, 17:30"],
  ["due Friday noon", "01/01/2027, 12:00"],
  ["due Friday. We meet at 3pm.", "01/01/2027, 23:59"],
  ["due Friday at midnight", "01/01/2027, 23:59"],
])("the time in %j", (text, expected) => {
  expect(read(text)).toBe(expected);
});

test.each([
  "this is important", "rent is due", "due at some point", "we sat down, it's important", "you may 3d print it, but it's important",
  "important: we're open 24/7", "important: 3/4 of the team is out", "important: notes from Dec 3", "important: last Friday's notes",
  "important: https://example.com/2027/01/05/post", "due 2/31", "due 13/45", "important: Fridays are quiet",
])("no date in %j", (text) => {
  expect(read(text)).toBeNull();
});

test("the date after the word due wins over other dates", () => {
  expect(read("We met Wednesday. The form is due Jan 8, and the trip is Jan 20.")).toBe("01/08/2027, 23:59");
  expect(read("Important: trip on Jan 20")).toBe("01/20/2027, 23:59");
});

test("days count from when the message was sent, in your time zone", () => {
  expect(read("due tomorrow", Date.UTC(2026, 11, 30, 7))).toBe("12/30/2026, 23:59"); // still the 29th in LA
});
