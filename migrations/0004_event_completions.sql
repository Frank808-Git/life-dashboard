-- Lets calendar events be ticked off too. SQLite can't change a CHECK, so the table is rebuilt.
CREATE TABLE completions_new (
  account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  list TEXT NOT NULL CHECK (list IN ('waiting', 'deadlines', 'events')),
  external_id TEXT NOT NULL,
  completed_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, list, external_id)
);
INSERT INTO completions_new (account_id, list, external_id, completed_at)
  SELECT account_id, list, external_id, completed_at FROM completions;
DROP TABLE completions;
ALTER TABLE completions_new RENAME TO completions;
