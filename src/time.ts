const formatters = new Map<string, Intl.DateTimeFormat>();

/** Creating a formatter is slow, and the first one can take several milliseconds, so each is made once. */
export function formatter(timeZone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = timeZone + JSON.stringify(options);
  let made = formatters.get(key);
  if (!made) formatters.set(key, (made = new Intl.DateTimeFormat("en-US", { timeZone, ...options })));
  return made;
}

type Part = "year" | "month" | "day" | "hour" | "minute" | "second";

function localParts(ms: number, timeZone: string): Record<Part, number> {
  const parts = formatter(timeZone, {
    hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(ms);
  return Object.fromEntries(parts.map((p) => [p.type, Number(p.value)])) as Record<Part, number>;
}

// Loads the date and time zone data while the Worker starts, which doesn't count toward a run's CPU limit.
localParts(0, "America/Los_Angeles");

/** The local calendar day of an instant, as YYYY-MM-DD. */
export function dateKey(ms: number, timeZone: string): string {
  const { year, month, day } = localParts(ms, timeZone);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function addDays(key: string, days: number): string {
  const date = new Date(`${key}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The instant at which clocks in `timeZone` read the given day and time. */
export function zonedTime(key: string, hour: number, minute: number, timeZone: string): number {
  const wanted = Date.parse(`${key}T00:00:00Z`) + (hour * 60 + minute) * 60_000;
  const firstGuess = wanted - offsetAt(wanted, timeZone);
  // The offset can differ at the corrected instant when the clocks change that day.
  return wanted - offsetAt(firstGuess, timeZone);
}

function offsetAt(ms: number, timeZone: string): number {
  const parts = localParts(ms, timeZone);
  const local = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return local - Math.floor(ms / 1000) * 1000;
}
