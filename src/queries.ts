import { dateKey, zonedTime } from "./time";
import type { CalendarEvent, DashboardData, Deadline, Message, Source } from "./types";

const DAY = 86_400_000;
const EVENT_WINDOW = 8 * DAY; // the page shows 7 local days, which can end up to a day later
const DEADLINE_WINDOW = 14 * DAY;
const MAX_MESSAGES = 50;

type Row<T, Flag extends keyof T> = Omit<T, Flag> & Record<Flag, number>;

const MESSAGE = "m.account_id || ':' || m.external_id AS id, m.kind, m.sender, m.title, m.snippet, m.sent_at AS sentAt, m.url";
const DEADLINE = "d.account_id || ':' || d.external_id AS id, d.title, d.course, d.due_at AS dueAt, d.url";
/** The same columns, from a message that names a date. */
const MESSAGE_DEADLINE = `m.account_id || ':' || m.external_id AS id, m.snippet AS title,
  m.sender || CASE m.kind WHEN 'dm' THEN ' in a direct message' ELSE ' in ' || m.title END AS course, m.due_at AS dueAt, m.url`;

export async function loadDashboard(db: D1Database, now: number, timeZone: string): Promise<DashboardData> {
  const midnight = zonedTime(dateKey(now, timeZone), 0, 0, timeZone);
  const [events, messages, deadlines, doneMessages, doneDeadlines, sources] = await db.batch([
    // All of today's, so an event can still be ticked off once it has ended.
    db.prepare(
      `SELECT e.account_id || ':' || e.external_id AS id, e.title, e.location, e.starts_at AS startsAt, e.ends_at AS endsAt,
              e.all_day AS allDay, e.url, c.external_id IS NOT NULL AS done
       FROM events e LEFT JOIN completions c ON c.account_id = e.account_id AND c.list = 'events' AND c.external_id = e.external_id
       WHERE e.ends_at > ?1 AND e.starts_at < ?2 ORDER BY e.starts_at, e.title`,
    ).bind(midnight, now + EVENT_WINDOW),
    db.prepare(
      `SELECT ${MESSAGE} FROM messages m
       WHERE m.needs_reply = 1 AND m.due_at IS NULL AND NOT EXISTS (
         SELECT 1 FROM completions c WHERE c.account_id = m.account_id AND c.list = 'waiting' AND c.external_id = m.external_id)
       ORDER BY m.sent_at DESC LIMIT ?1`,
    ).bind(MAX_MESSAGES),
    // Past deadlines appear only when the source confirms the work is missing. Ones from messages show
    // however far away they are, because they appear nowhere else.
    db.prepare(
      `SELECT ${DEADLINE} FROM deadlines d
       WHERE d.due_at < ?2 AND d.submitted IS NOT 1 AND (d.due_at >= ?1 OR d.submitted = 0) AND NOT EXISTS (
         SELECT 1 FROM completions c WHERE c.account_id = d.account_id AND c.list = 'deadlines' AND c.external_id = d.external_id)
       UNION ALL
       SELECT ${MESSAGE_DEADLINE} FROM messages m
       WHERE m.due_at >= ?1 AND NOT EXISTS (
         SELECT 1 FROM completions c WHERE c.account_id = m.account_id AND c.list = 'deadlines' AND c.external_id = m.external_id)
       ORDER BY dueAt, title`,
    ).bind(now, now + DEADLINE_WINDOW),
    // Completed tasks stay for the rest of the day, whatever happens to them at the source.
    db.prepare(
      `SELECT ${MESSAGE} FROM completions c JOIN messages m USING (account_id, external_id)
       WHERE c.list = 'waiting' AND m.due_at IS NULL AND c.completed_at >= ?1 ORDER BY c.completed_at DESC`,
    ).bind(midnight),
    db.prepare(
      `SELECT ${DEADLINE}, c.completed_at AS completedAt FROM completions c JOIN deadlines d USING (account_id, external_id)
       WHERE c.list = 'deadlines' AND c.completed_at >= ?1
       UNION ALL
       SELECT ${MESSAGE_DEADLINE}, c.completed_at FROM completions c JOIN messages m USING (account_id, external_id)
       WHERE c.list = 'deadlines' AND m.due_at IS NOT NULL AND c.completed_at >= ?1
       ORDER BY completedAt DESC`,
    ).bind(midnight),
    db.prepare(
      `SELECT label, last_synced_at AS lastSyncedAt, last_error IS NOT NULL AS failing
       FROM accounts ORDER BY label`,
    ),
  ]);
  return {
    events: (events!.results as Row<CalendarEvent, "allDay" | "done">[]).map((e) => ({ ...e, allDay: e.allDay === 1, done: e.done === 1 })),
    messages: messages!.results as unknown as Message[],
    deadlines: deadlines!.results as unknown as Deadline[],
    completed: {
      messages: doneMessages!.results as unknown as Message[],
      deadlines: doneDeadlines!.results as unknown as Deadline[],
    },
    sources: (sources!.results as Row<Source, "failing">[]).map((s) => ({ ...s, failing: s.failing === 1 })),
  };
}
