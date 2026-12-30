-- What only we know about a subscription sold on the website, by Stripe's own id for it.
-- Run it right after the deploy: the code before this one writes to_report, and the code with it needs the table.
CREATE TABLE web_purchases (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- When the payment for its current period was given back in full. It never opens the app again.
  refunded_at INTEGER,
  -- Since when RevenueCat has had to be told about it. Null once it has been.
  report_since INTEGER,
  -- How many times there was something to tell, so that news which comes meanwhile isn't taken as told.
  news INTEGER NOT NULL DEFAULT 1,
  -- While a request is telling RevenueCat, which refuses two at once. In milliseconds.
  posting_until INTEGER
);
CREATE INDEX web_purchases_user ON web_purchases (user_id);
ALTER TABLE subscriptions DROP COLUMN to_report;
