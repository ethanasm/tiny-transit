-- What only the website's checkout says about a subscription, for the right to withdraw in the EU and
-- the UK. Null for one bought on iPhone.
-- When it was bought. Renewals leave it alone.
ALTER TABLE subscriptions ADD COLUMN sold_at INTEGER;
ALTER TABLE subscriptions ADD COLUMN currency TEXT;
-- From the billing address.
ALTER TABLE subscriptions ADD COLUMN country TEXT;
-- When the person withdrew. What had started by then stays over, whatever RevenueCat still says.
ALTER TABLE subscriptions ADD COLUMN withdrawn_at INTEGER;
-- Whether there was a payment to give back then.
ALTER TABLE subscriptions ADD COLUMN withdrawal_refunded INTEGER;
