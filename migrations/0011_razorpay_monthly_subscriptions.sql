-- Razorpay monthly recurring subscriptions (Test Mode integration).
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS razorpay_subscription_plans (
  plan_id TEXT PRIMARY KEY,
  provider_plan_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS razorpay_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL,
  provider_plan_id TEXT NOT NULL,
  provider_subscription_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  current_start INTEGER,
  current_end INTEGER,
  cancel_at_cycle_end INTEGER NOT NULL DEFAULT 0 CHECK (cancel_at_cycle_end IN (0, 1)),
  last_payment_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_razorpay_subscriptions_user_status
  ON razorpay_subscriptions(user_id, status, created_at);
