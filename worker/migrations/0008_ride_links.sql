-- Links that let anyone watch one vehicle on one trip (src/share.ts). A row is deleted when its link ends,
-- so nothing is kept of a ride once it is over. Only hashes of the link and of the key that ends it are
-- kept, so a copy of this table opens none of them.
-- Run it before RIDE_LINKS is switched on. Until then nothing reads it.
CREATE TABLE ride_links (
  link_hash TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  -- A keyed hash of the account or App Store subscription that made it, to limit how many one has open.
  maker TEXT NOT NULL,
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
CREATE INDEX ride_links_maker ON ride_links (maker);
CREATE INDEX ride_links_expiry ON ride_links (expires_at);
