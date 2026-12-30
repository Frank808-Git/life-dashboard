import { addDays, dateKey, zonedTime } from "./time";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const NTH = "(\\d{1,2})(?:st|nd|rd|th)?";
const YEAR = "(?:,?\\s+(\\d{4})\\b)?";

const ISO = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g;
const MONTH_FIRST = new RegExp(`\\b${MONTH}\\.?\\s+${NTH}\\b${YEAR}`, "gi");
const DAY_FIRST = new RegExp(`\\b${NTH}\\s+(?:of\\s+)?${MONTH}\\b${YEAR}`, "gi");
/** Month first, as in the US. "3/4 of the team" is a fraction. */
const SLASHES = /(?<![\d/.])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d/])(?!\s+of\b)/g;
const NEAR = /\b(?:(today|tonight|eod|end of day)|(tomorrow|tmrw))\b/gi;
const WEEKDAY = /(?:\b(last|past|next)\s+)?\b(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b/gi;
/** Also ordinary words, so they only count with a capital. */
const AMBIGUOUS = ["may", "sat", "sun", "wed"];

const TIME = "(?:(\\d{1,2})(?::(\\d{2}))?\\s*([ap])\\.?m\\b\\.?|(\\d{1,2}):(\\d{2})\\b|\\b(noon)\\b)";
const TIME_AFTER = new RegExp(TIME, "i");
const TIME_BEFORE = new RegExp(`${TIME}[\\s,]*(?:on\\s+)?$`, "i");

interface Found {
  index: number;
  end: number;
  /** YYYY-MM-DD */
  day: string;
}

/**
 * The moment a message names as its deadline, or null. Without a time that's the end of the day.
 * These are rules, not understanding: "important: great work today" counts as a date too.
 */
export function findDue(message: string, sentAt: number, timeZone: string): number | null {
  const text = message.replace(/https?:\/\/\S+/gi, " ");
  const sent = dateKey(sentAt, timeZone);
  const exact = exactDates(text, sent);
  // In "Friday, Jan 8" the date says which Friday.
  const loose = looseDates(text, sent).filter((l) => !exact.some((e) => e.index >= l.end && e.index - l.end <= 3));
  const upcoming = [...exact, ...loose]
    .sort((a, b) => a.index - b.index)
    .map((found) => ({ index: found.index, dueAt: at(found, text, timeZone) }))
    .filter(({ dueAt }) => dueAt > sentAt);
  const word = /\bdue\b/i.exec(text) ?? /\b(?:deadline|by|before)\b/i.exec(text);
  return (upcoming.find(({ index }) => word && index > word.index) ?? upcoming[0])?.dueAt ?? null;
}

function exactDates(text: string, sent: string): Found[] {
  const found: Found[] = [];
  const add = (match: RegExpExecArray, month: number, day: string, year?: string) => {
    const key = year ? toKey(Number(year.length === 2 ? `20${year}` : year), month, Number(day)) : nearest(sent, month, Number(day));
    if (key) found.push({ index: match.index, end: match.index + match[0].length, day: key });
  };
  const named = (match: RegExpExecArray, name: string, day: string, year?: string) => {
    if (!AMBIGUOUS.includes(name)) add(match, MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1, day, year);
  };
  for (const m of text.matchAll(ISO)) add(m, Number(m[2]), m[3]!, m[1]);
  for (const m of text.matchAll(MONTH_FIRST)) named(m, m[1]!, m[2]!, m[3]);
  for (const m of text.matchAll(DAY_FIRST)) named(m, m[2]!, m[1]!, m[3]);
  for (const m of text.matchAll(SLASHES)) add(m, Number(m[1]), m[2]!, m[3]);
  return found;
}

function looseDates(text: string, sent: string): Found[] {
  const found: Found[] = [];
  const add = (match: RegExpExecArray, days: number) =>
    found.push({ index: match.index, end: match.index + match[0].length, day: addDays(sent, days) });
  for (const m of text.matchAll(NEAR)) add(m, m[2] ? 1 : 0);
  const today = new Date(`${sent}T00:00:00Z`).getUTCDay();
  for (const m of text.matchAll(WEEKDAY)) {
    const [, which, name] = m;
    if (/last|past/i.test(which ?? "") || AMBIGUOUS.includes(name!)) continue;
    const day = DAYS.indexOf(name!.slice(0, 3).toLowerCase());
    const ahead = (day - today + 7) % 7;
    // "Next Friday" is the one in the week after this one, and weeks start on Monday.
    const leftThisWeek = (7 - today) % 7;
    add(m, which && ahead <= leftThisWeek ? ahead + 7 : ahead);
  }
  return found;
}

function at({ index, end, day }: Found, text: string, timeZone: string): number {
  // Only this sentence, so "due Friday. We meet at 3pm" isn't due at 3.
  const after = text.slice(end, end + 24).split(/[.!?;]\s|\n/)[0]!;
  const time = TIME_AFTER.exec(after) ?? TIME_BEFORE.exec(text.slice(Math.max(0, index - 24), index));
  const [hour, minute] = (time && clock(time)) ?? [23, 59];
  return zonedTime(day, hour, minute, timeZone);
}

function clock([, hour12, minute12, half, hour24, minute24, noon]: RegExpExecArray): [number, number] | null {
  if (noon) return [12, 0];
  if (half) {
    const hour = Number(hour12);
    const minute = Number(minute12 ?? 0);
    return hour >= 1 && hour <= 12 && minute < 60 ? [(hour % 12) + (half.toLowerCase() === "p" ? 12 : 0), minute] : null;
  }
  const hour = Number(hour24);
  const minute = Number(minute24);
  if (hour > 23 || minute > 59) return null;
  return [hour >= 1 && hour <= 7 ? hour + 12 : hour, minute]; // nobody means 5:30 in the morning
}

function toKey(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.toISOString().slice(0, 10) : null;
}

/** Without a year, the closest one: in December, "Jan 5" is next year and "Nov 30" is this year. */
function nearest(sent: string, month: number, day: number): string | null {
  const year = Number(sent.slice(0, 4));
  const distance = (key: string) => Math.abs(Date.parse(key) - Date.parse(sent));
  const keys = [year - 1, year, year + 1].map((y) => toKey(y, month, day)).filter((key) => key !== null);
  return keys.sort((a, b) => distance(a) - distance(b))[0] ?? null;
}
