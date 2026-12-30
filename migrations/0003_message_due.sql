-- When a Slack message names a date, it is listed as a deadline instead of waiting for a reply.
ALTER TABLE messages ADD COLUMN due_at INTEGER;
