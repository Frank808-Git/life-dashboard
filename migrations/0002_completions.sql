-- Tasks ticked off on the dashboard. They are kept apart from messages and deadlines, because the
-- syncs rewrite those. Rows stay after a task leaves the page, or it would come back.
CREATE TABLE completions (
  account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  list TEXT NOT NULL CHECK (list IN ('waiting', 'deadlines')),
  external_id TEXT NOT NULL,
  completed_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, list, external_id)
);
