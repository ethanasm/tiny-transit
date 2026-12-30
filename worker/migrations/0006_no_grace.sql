-- A failed renewal ends access until it is paid, so no row has extra days any more.
-- Run it after the deploy: the code before this one still writes the column.
ALTER TABLE subscriptions DROP COLUMN grace_until;
