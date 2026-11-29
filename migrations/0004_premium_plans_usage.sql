-- CIVIL AI monthly subscription plan identifiers and usage counters.
-- Existing users, sessions and entitlements are preserved. Existing entitlements
-- remain valid, but new plan-specific usage requires a plan_id assigned by a
-- verified subscription/payment workflow.

ALTER TABLE premium_entitlements ADD COLUMN plan_id TEXT;

CREATE TABLE IF NOT EXISTS premium_usage (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  feature_key TEXT NOT NULL,
  period_key TEXT NOT NULL,
  used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, feature_key, period_key)
);

CREATE INDEX IF NOT EXISTS idx_premium_usage_period
  ON premium_usage(user_id, period_key);
