export interface Env {
  MODE: string;
  TIME_ZONE: string;
  /** Missing in the demo. */
  DB?: D1Database;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  ALLOWED_EMAIL?: string;
  TOKEN_KEYS?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Emails of the Google accounts that may be connected, comma separated. */
  GOOGLE_ACCOUNTS?: string;
  /** Email of the one Google account whose calendar is synced. */
  CALENDAR_ACCOUNT?: string;
  /** The school's Canvas address, and an access token made in its settings. */
  CANVAS_URL?: string;
  CANVAS_TOKEN?: string;
  /** User tokens for two Slack workspaces. */
  SLACK_TOKEN_1?: string;
  SLACK_TOKEN_2?: string;
}

/** A setting is missing. The message is safe to show: it only names the setting. */
export class SetupError extends Error {}

export function required(env: Env, name: "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET" | "TOKEN_KEYS" | "CANVAS_URL" | "CANVAS_TOKEN"): string {
  const value = env[name];
  if (!value) throw new SetupError(`${name} is not set`);
  return value;
}
