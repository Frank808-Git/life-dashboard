import { expect, test } from "vitest";
import { addDays, dateKey, zonedTime } from "../src/time";

const LA = "America/Los_Angeles";

test("dateKey uses the local day, not the UTC day", () => {
  expect(dateKey(Date.UTC(2026, 11, 29, 5), LA)).toBe("2026-12-28");
});

test("addDays crosses a year boundary", () => {
  expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
});

test("zonedTime converts local time in winter and summer", () => {
  expect(zonedTime("2026-12-28", 9, 30, LA)).toBe(Date.UTC(2026, 11, 28, 17, 30));
  expect(zonedTime("2026-07-01", 9, 30, LA)).toBe(Date.UTC(2026, 6, 1, 16, 30));
});

test("zonedTime is right on the days the clocks change", () => {
  expect(zonedTime("2027-03-14", 1, 0, LA)).toBe(Date.UTC(2027, 2, 14, 9));
  expect(zonedTime("2027-03-14", 4, 0, LA)).toBe(Date.UTC(2027, 2, 14, 11));
  expect(zonedTime("2027-11-07", 4, 0, LA)).toBe(Date.UTC(2027, 10, 7, 12));
});
