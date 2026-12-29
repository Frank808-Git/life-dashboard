import type { CalendarEvent, DashboardData, Deadline, Message, Source } from "./types";

const DAY = 86_400_000;
const EVENT_WINDOW = 8 * DAY; // the page shows 7 local days, which can end up to a day later
const DEADLINE_WINDOW = 14 * DAY;
const MAX_MESSAGES = 50;

type Row<T, Flag extends keyof T> = Omit<T, Flag> & Record<Flag, number>;

export async function loadDashboard(db: D1Database, now: number): Promise<DashboardData> {
  const [events, messages, deadlines, sources] = await db.batch([
    db.prepare(
      `SELECT title, location, starts_at AS startsAt, ends_at AS endsAt, all_day AS allDay, url
       FROM events WHERE ends_at > ?1 AND starts_at < ?2 ORDER BY starts_at, title`,
    ).bind(now, now + EVENT_WINDOW),
    db.prepare(
      `SELECT kind, sender, title, snippet, sent_at AS sentAt, url
       FROM messages WHERE needs_reply = 1 ORDER BY sent_at DESC LIMIT ?1`,
    ).bind(MAX_MESSAGES),
    // Past deadlines appear only when the source confirms the work is missing.
    db.prepare(
      `SELECT title, course, due_at AS dueAt, url
       FROM deadlines
       WHERE due_at < ?2 AND submitted IS NOT 1 AND (due_at >= ?1 OR submitted = 0)
       ORDER BY due_at, title`,
    ).bind(now, now + DEADLINE_WINDOW),
    db.prepare(
      `SELECT label, last_synced_at AS lastSyncedAt, last_error IS NOT NULL AS failing
       FROM accounts ORDER BY label`,
    ),
  ]);
  return {
    events: (events!.results as Row<CalendarEvent, "allDay">[]).map((e) => ({ ...e, allDay: e.allDay === 1 })),
    messages: messages!.results as unknown as Message[],
    deadlines: deadlines!.results as unknown as Deadline[],
    sources: (sources!.results as Row<Source, "failing">[]).map((s) => ({ ...s, failing: s.failing === 1 })),
  };
}
