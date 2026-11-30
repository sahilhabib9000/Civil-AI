-- Server-recorded Premium outputs with idempotency keys.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS premium_outputs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_key TEXT NOT NULL,
  feature_key TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processing', 'completed', 'denied')),
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, request_key)
);

CREATE INDEX IF NOT EXISTS idx_premium_outputs_user_created
  ON premium_outputs(user_id, created_at);
