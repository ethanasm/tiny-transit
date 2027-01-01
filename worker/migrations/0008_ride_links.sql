-- Links that let anyone watch one vehicle on one trip (src/share.ts). A row is deleted when its link ends,
-- so nothing is kept of a ride once it is over. Nothing here says whose it is, and only hashes of the
-- link and of the key that ends it are kept, so a copy of this table opens none of them.
-- Run it before RIDE_LINKS is switched on. Until then nothing reads it.
CREATE TABLE ride_links (
  link_hash TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  -- A hash of the pass it was made with, which holds no account either, to limit how many one pass makes.
  pass_hash TEXT NOT NULL,
  -- As the map has it, with its agency: muni:2004 or bart:1234567.
  vehicle TEXT NOT NULL,
  trip TEXT NOT NULL,
  line TEXT NOT NULL,
  stop TEXT NOT NULL,
  -- Its place in a bus line's list of stops, as a loop can call at one twice. Null for trains.
  stop_index INTEGER,
  -- When the vehicle was last expected at the stop.
  arrives INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX ride_links_pass ON ride_links (pass_hash);
CREATE INDEX ride_links_expiry ON ride_links (expires_at);
