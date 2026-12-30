-- Which of the emails that EU and UK law asks for went out, so that each goes once. `period` is the
-- time that it is about.
CREATE TABLE sent_emails (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  period INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, period)
);
