-- Track provider event creation time so delayed webhook deliveries cannot
-- overwrite a newer subscription state.
ALTER TABLE razorpay_subscriptions
  ADD COLUMN last_event_created_at INTEGER;
