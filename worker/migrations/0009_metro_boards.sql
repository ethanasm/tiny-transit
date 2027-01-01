-- Screens at home that show the live map on someone's subscription, without being signed in (src/board.ts).
-- Only hashes of their keys are kept, so a copy of these tables opens nothing. Deleting the account deletes its rows.
-- Run it before METRO_BOARD is switched on. Until then nothing reads it.

-- A code on a screen, waiting for a subscriber to type it in. Gone within the hour after its ten minutes.
CREATE TABLE board_pairings (
  id TEXT PRIMARY KEY,
  -- Keyed with ACCOUNTS_SECRET, as a plain hash of six digits is no secret.
  code_hash TEXT NOT NULL UNIQUE,
  -- Of the key that only the screen has, which it trades in for its session.
  key_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  -- A keyed hash of the address it came from, to limit how many one place can have.
  source_hash TEXT NOT NULL,
  -- Null until someone confirms it.
  user_id TEXT REFERENCES users (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX board_pairings_user ON board_pairings (user_id);
CREATE INDEX board_pairings_expiry ON board_pairings (expires_at);

CREATE TABLE board_displays (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- When it last asked for the map, to the hour.
  seen_at INTEGER NOT NULL,
  -- Until when the subscription needn't be looked up again.
  checked_until INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX board_displays_user ON board_displays (user_id);
CREATE INDEX board_displays_expiry ON board_displays (expires_at);

-- How many codes someone has typed in lately, so that nobody can go through them all.
CREATE TABLE board_tries (
  user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  since INTEGER NOT NULL,
  tries INTEGER NOT NULL
);
