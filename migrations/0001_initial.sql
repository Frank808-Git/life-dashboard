-- All times are Unix milliseconds in UTC.

CREATE TABLE accounts (
  id INTEGER PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('google', 'slack', 'canvas')),
  external_id TEXT NOT NULL,
  label TEXT NOT NULL,
  token TEXT,              -- encrypted, see src/crypto.ts
  cursor TEXT,             -- where the next sync continues from
  last_synced_at INTEGER,
  last_error TEXT,
  UNIQUE (provider, external_id)
);

CREATE TABLE events (
  account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  location TEXT,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL, -- exclusive
  all_day INTEGER NOT NULL DEFAULT 0,
  url TEXT,
  PRIMARY KEY (account_id, external_id)
);
CREATE INDEX events_by_end ON events (ends_at);

CREATE TABLE messages (
  account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('email', 'dm', 'mention', 'keyword')),
  sender TEXT NOT NULL,
  title TEXT NOT NULL,     -- email subject or Slack channel
  snippet TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  from_me INTEGER NOT NULL DEFAULT 0,
  needs_reply INTEGER NOT NULL DEFAULT 0,
  url TEXT,
  PRIMARY KEY (account_id, external_id)
);
CREATE INDEX messages_waiting ON messages (sent_at) WHERE needs_reply = 1;
CREATE INDEX messages_by_thread ON messages (account_id, thread_id);

CREATE TABLE deadlines (
  account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  course TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  submitted INTEGER,       -- NULL when the source can't tell
  url TEXT,
  PRIMARY KEY (account_id, external_id)
);
CREATE INDEX deadlines_by_due ON deadlines (due_at);
