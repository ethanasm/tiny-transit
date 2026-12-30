-- The Stripe subscriptions that a withdrawal ended and RevenueCat hasn't been told about yet, with a
-- space between them. The iPhone app goes by RevenueCat, so until then it can stay open.
ALTER TABLE subscriptions ADD COLUMN to_report TEXT;
