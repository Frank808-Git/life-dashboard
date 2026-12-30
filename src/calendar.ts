import { getJson, type Fetch } from "./google";
import { dateKey, zonedTime } from "./time";
import type { CalendarEvent } from "./types";

const DAY = 86_400_000;
/** Further ahead than the page shows, so a few days of failed syncs still leave it full. */
const WINDOW = 14 * DAY;
const MAX_PAGES = 10;

type GoogleTime = { date: string } | { dateTime: string };

interface GoogleEvent {
  id: string;
  status?: string;
  eventType?: string;
  summary?: string;
  location?: string;
  htmlLink?: string;
  start: GoogleTime;
  end: GoogleTime;
  attendees?: { self?: boolean; responseStatus?: string }[];
}

/** Its ID is Google's own. */
type StoredEvent = Omit<CalendarEvent, "done">;

/**
 * Copies today's and upcoming events from the account's main calendar. It reads the whole window each
 * time, usually one request, because Google's incremental mode can't follow a moving window.
 */
export async function syncCalendar(
  db: D1Database, fetch: Fetch, accountId: number, accessToken: string, now: number, timeZone: string,
): Promise<void> {
  const events = await fetchEvents(fetch, accessToken, now, timeZone);
  await storeEvents(db, accountId, events.filter(isRelevant).map((e) => toStored(e, timeZone)));
}

async function fetchEvents(fetch: Fetch, accessToken: string, now: number, timeZone: string): Promise<GoogleEvent[]> {
  const url = new URL("https://www.googleapis.com/calendar/v3/calendars/primary/events");
  url.search = new URLSearchParams({
    singleEvents: "true",
    timeMin: new Date(zonedTime(dateKey(now, timeZone), 0, 0, timeZone)).toISOString(),
    timeMax: new Date(now + WINDOW).toISOString(),
    maxResults: "250",
    maxAttendees: "1", // just the owner, whose answer is all we need
    fields: "nextPageToken,items(id,status,eventType,summary,location,htmlLink,start,end,attendees(self,responseStatus))",
  }).toString();

  const events: GoogleEvent[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const body = await getJson<{ items?: GoogleEvent[]; nextPageToken?: string }>(fetch, url, accessToken);
    events.push(...(body.items ?? []));
    if (!body.nextPageToken) return events;
    url.searchParams.set("pageToken", body.nextPageToken);
  }
  // Storing a partial list would delete the events that are missing from it.
  throw new Error(`The calendar has more than ${MAX_PAGES} pages of upcoming events`);
}

function isRelevant(event: GoogleEvent): boolean {
  const declined = event.attendees?.some((a) => a.self && a.responseStatus === "declined");
  return event.status !== "cancelled" && event.eventType !== "workingLocation" && !declined;
}

function toStored(event: GoogleEvent, timeZone: string): StoredEvent {
  const instant = (t: GoogleTime) => ("date" in t ? zonedTime(t.date, 0, 0, timeZone) : Date.parse(t.dateTime));
  const startsAt = instant(event.start);
  return {
    id: event.id,
    title: event.summary || "(No title)",
    location: event.location ?? null,
    startsAt,
    endsAt: Math.max(instant(event.end), startsAt + 1), // the end is exclusive, so it can't equal the start
    allDay: "date" in event.start,
    url: event.htmlLink ?? null,
  };
}

/** Makes the stored events match the list, in two queries and writing only rows that differ. */
async function storeEvents(db: D1Database, accountId: number, events: StoredEvent[]): Promise<void> {
  const json = JSON.stringify(events);
  await db.batch([
    db.prepare(
      `DELETE FROM events WHERE account_id = ?1
       AND external_id NOT IN (SELECT value ->> 'id' FROM json_each(?2))`,
    ).bind(accountId, json),
    db.prepare(
      `INSERT INTO events (account_id, external_id, title, location, starts_at, ends_at, all_day, url)
       SELECT ?1, value ->> 'id', value ->> 'title', value ->> 'location', value ->> 'startsAt',
              value ->> 'endsAt', value ->> 'allDay', value ->> 'url'
       FROM json_each(?2) WHERE true
       ON CONFLICT (account_id, external_id) DO UPDATE SET
         title = excluded.title, location = excluded.location, starts_at = excluded.starts_at,
         ends_at = excluded.ends_at, all_day = excluded.all_day, url = excluded.url
       WHERE (title, location, starts_at, ends_at, all_day, url) IS NOT
         (excluded.title, excluded.location, excluded.starts_at, excluded.ends_at, excluded.all_day, excluded.url)`,
    ).bind(accountId, json),
  ]);
}
