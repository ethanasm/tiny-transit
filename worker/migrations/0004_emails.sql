-- The emails that EU and UK law asks for, so that each goes once. `period` is the time that it is
-- about. One is claimed before it is sent, and a claim that came to nothing can be taken again.
CREATE TABLE emails (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  period INTEGER NOT NULL,
  claimed_at INTEGER NOT NULL,
  sent_at INTEGER,
  PRIMARY KEY (user_id, kind, period)
);
