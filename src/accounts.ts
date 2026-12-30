import { decryptToken, encryptToken } from "./crypto";

export interface AccountRef {
  provider: "google" | "slack" | "canvas";
  externalId: string;
}

const contextOf = (account: AccountRef) => `${account.provider}:${account.externalId}`;

/** Connects an account, or replaces the token of one already connected. */
export async function saveToken(
  db: D1Database, keys: string, account: AccountRef & { label: string }, token: string,
): Promise<void> {
  const sealed = await encryptToken(token, keys, contextOf(account));
  await db.prepare(
    `INSERT INTO accounts (provider, external_id, label, token) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT (provider, external_id) DO UPDATE SET label = ?3, token = ?4, last_error = NULL`,
  ).bind(account.provider, account.externalId, account.label, sealed).run();
}

export async function loadToken(db: D1Database, keys: string, account: AccountRef): Promise<string | null> {
  const sealed = await db.prepare("SELECT token FROM accounts WHERE provider = ?1 AND external_id = ?2")
    .bind(account.provider, account.externalId).first<string>("token");
  return sealed === null ? null : decryptToken(sealed, keys, contextOf(account));
}

/** Finds or adds the row for a source whose token is a Worker secret, so the row only holds its status. */
export async function openAccount(db: D1Database, account: AccountRef, label: string): Promise<{ id: number; lastSyncedAt: number | null }> {
  await db.prepare("INSERT INTO accounts (provider, external_id, label) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING")
    .bind(account.provider, account.externalId, label).run();
  const row = await db.prepare("SELECT id, last_synced_at AS lastSyncedAt FROM accounts WHERE provider = ?1 AND external_id = ?2")
    .bind(account.provider, account.externalId).first<{ id: number; lastSyncedAt: number | null }>();
  return row!;
}

/** Saves how a sync went. The page shows the errors, so they must never contain a secret. */
export async function recordSync(db: D1Database, id: number, now: number, errors: string[]): Promise<void> {
  if (errors.length === 0) {
    await db.prepare("UPDATE accounts SET last_synced_at = ?2, last_error = NULL WHERE id = ?1").bind(id, now).run();
    return;
  }
  const message = errors.join(". ");
  console.error(`Sync failed for account ${id}: ${message}`);
  await db.prepare("UPDATE accounts SET last_error = ?2 WHERE id = ?1").bind(id, message).run();
}
