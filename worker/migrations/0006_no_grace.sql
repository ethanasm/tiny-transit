-- A failed renewal ends access until it is paid, so no row has extra days any more.
ALTER TABLE subscriptions DROP COLUMN grace_until;
