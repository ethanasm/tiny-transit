-- Accounts for Google and Apple sign-in. Times are Unix seconds.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

-- One row per way of signing in. A person can have both.
CREATE TABLE identities (
  provider TEXT NOT NULL CHECK (provider IN ('google', 'apple')),
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- Null when the provider gave none, or did not say it was verified.
  email TEXT,
  -- The same address, only while the provider vouches that this person still owns it. Another
  -- sign-in with the same one opens the same account.
  trusted_email TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX identities_user ON identities (user_id);
CREATE INDEX identities_trusted_email ON identities (trusted_email);

-- Apple wants the token revoked when the account is deleted. Encrypted, one per Apple client.
CREATE TABLE apple_tokens (
  subject TEXT NOT NULL,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token TEXT NOT NULL,
  PRIMARY KEY (subject, client_id)
);
CREATE INDEX apple_tokens_user ON apple_tokens (user_id);

-- Only a hash of the token is kept, so a copy of this table signs nobody in.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expiry ON sessions (expires_at);
