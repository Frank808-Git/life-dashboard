// Kept out of index.ts, because the Workers runtime only accepts handlers as exports there.

// Every run has its own CPU limit, so each account gets a run of its own. These must match wrangler.jsonc.
/** Google accounts take turns across these, in the order they were connected. */
export const GOOGLE_CRONS = ["*/15 * * * *", "10-59/15 * * * *"];
export const CANVAS_CRON = "5-59/15 * * * *";

/** One for each Slack workspace. That makes five in all, the most a free account allows. */
export const SLACK_CRONS = ["7-59/15 * * * *", "12-59/15 * * * *"];
