-- Who has paid, as RevenueCat last reported it. Times are Unix seconds. No card details, ever.
-- An account marked free never needs a subscription. Set by hand.
ALTER TABLE users ADD COLUMN free INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN stripe_customer_live TEXT;
ALTER TABLE users ADD COLUMN stripe_customer_test TEXT;

-- One row per store, so paying in one never overwrites the other.
CREATE TABLE subscriptions (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  store TEXT NOT NULL CHECK (store IN ('app_store', 'stripe')),
  sandbox INTEGER NOT NULL,
  product_id TEXT NOT NULL,
  is_trial INTEGER NOT NULL,
  period_started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  -- Access while a failed renewal is tried again.
  grace_until INTEGER,
  -- When the payment that is failing now first failed.
  problem_since INTEGER,
  will_renew INTEGER NOT NULL,
  checked_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, store, sandbox)
);

-- A keyed hash of each sign-in that has had a free trial. It outlives the account.
CREATE TABLE used_trials (
  identity_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

-- How many passes an App Store subscription was given on a day, so one can't serve a crowd.
CREATE TABLE apple_passes (
  subscription TEXT NOT NULL,
  day INTEGER NOT NULL,
  passes INTEGER NOT NULL,
  PRIMARY KEY (subscription, day)
);
