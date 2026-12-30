import type { TaskList } from "./types";

export interface Tick {
  list: TaskList;
  /** As the page shows it: the account's number, a colon, and the source's own ID. */
  id: string;
  done: boolean;
}

/** What can be ticked off in each list. */
const TASKS: Record<TaskList, string> = {
  waiting: "SELECT account_id, external_id FROM messages WHERE due_at IS NULL",
  deadlines: "SELECT account_id, external_id FROM deadlines UNION ALL SELECT account_id, external_id FROM messages WHERE due_at IS NOT NULL",
  events: "SELECT account_id, external_id FROM events",
};

/** Saves a tick, or takes it back. IDs that aren't a task in that list are ignored. */
export async function setDone(db: D1Database, { list, id, done }: Tick, now: number): Promise<void> {
  const colon = id.indexOf(":");
  const account = Number(id.slice(0, colon));
  const externalId = id.slice(colon + 1);
  if (colon < 1 || !Number.isSafeInteger(account)) return;
  if (!done) {
    await db.prepare("DELETE FROM completions WHERE account_id = ?1 AND list = ?2 AND external_id = ?3")
      .bind(account, list, externalId).run();
    return;
  }
  await db.prepare(
    `INSERT INTO completions (account_id, list, external_id, completed_at)
     SELECT account_id, ?2, external_id, ?4 FROM (${TASKS[list]}) WHERE account_id = ?1 AND external_id = ?3
     ON CONFLICT DO NOTHING`,
  ).bind(account, list, externalId, now).run();
}

export function parseTick(form: FormData): Tick | null {
  const [list, id, done] = ["list", "id", "done"].map((name) => form.get(name));
  if ((list !== "waiting" && list !== "deadlines" && list !== "events") || typeof id !== "string" || (done !== "0" && done !== "1")) return null;
  return { list, id, done: done === "1" };
}
