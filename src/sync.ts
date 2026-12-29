import { loadToken, recordSync } from "./accounts";
import { syncCalendar } from "./calendar";
import { required, type Env } from "./env";
import { syncMail } from "./gmail";
import { refreshAccessToken, type Fetch } from "./google";

/** Which part of the accounts to sync: every `of`th one, starting at `run`. */
export interface Share {
  run: number;
  of: number;
}

/** Copies mail and calendar from the connected Google accounts. A failure is saved on the account, and the page then says so. */
export async function syncAll(env: Env, now: number, fetch: Fetch, { run, of }: Share = { run: 0, of: 1 }): Promise<void> {
  if (env.MODE === "demo") return;
  const db = env.DB;
  if (!db) throw new Error("The DB binding is missing");

  const { results: accounts } = await db.prepare(
    `SELECT id, external_id AS email, external_id = ?1 COLLATE NOCASE AS hasCalendar FROM accounts
     WHERE provider = 'google' AND token IS NOT NULL ORDER BY id`,
  ).bind(env.CALENDAR_ACCOUNT ?? "").all<{ id: number; email: string; hasCalendar: number }>();

  for (const { id, email, hasCalendar } of accounts.filter((_, index) => index % of === run)) {
    const errors: string[] = [];
    const attempt = async (work: () => Promise<void>) => {
      try {
        await work();
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    };

    await attempt(async () => {
      const client = { clientId: required(env, "GOOGLE_CLIENT_ID"), clientSecret: required(env, "GOOGLE_CLIENT_SECRET") };
      const refreshToken = await loadToken(db, required(env, "TOKEN_KEYS"), { provider: "google", externalId: email });
      const accessToken = await refreshAccessToken(fetch, client, refreshToken!);
      // One can fail without stopping the other.
      if (hasCalendar) await attempt(() => syncCalendar(db, fetch, id, accessToken, now, env.TIME_ZONE));
      await attempt(() => syncMail(db, fetch, { id, email }, accessToken, env.TIME_ZONE));
    });

    await recordSync(db, id, now, errors);
  }
}
