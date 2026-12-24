-- Per-cycle recurring subscription receipts and refund adjustment statements.
-- Documents are payment confirmations only, never statutory tax invoices or credit notes.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS subscription_payment_receipts (
  id TEXT PRIMARY KEY,
  receipt_number TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  provider_subscription_id TEXT NOT NULL REFERENCES razorpay_subscriptions(provider_subscription_id) ON DELETE RESTRICT,
  provider_payment_id TEXT NOT NULL UNIQUE,
  plan_id TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency = 'INR'),
  cycle_start INTEGER,
  cycle_end INTEGER,
  captured_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subscription_receipts_user_created
  ON subscription_payment_receipts(user_id, created_at);

CREATE TABLE IF NOT EXISTS subscription_refund_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  provider_subscription_id TEXT NOT NULL REFERENCES razorpay_subscriptions(provider_subscription_id) ON DELETE RESTRICT,
  provider_payment_id TEXT NOT NULL UNIQUE,
  provider_refund_id TEXT UNIQUE,
  request_key TEXT NOT NULL UNIQUE,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency = 'INR'),
  status TEXT NOT NULL CHECK (status IN ('requested', 'created', 'processed', 'failed')),
  reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  processed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_subscription_refunds_user_created
  ON subscription_refund_requests(user_id, created_at);

CREATE TABLE IF NOT EXISTS subscription_refund_adjustments (
  id TEXT PRIMARY KEY,
  statement_number TEXT NOT NULL UNIQUE,
  refund_id TEXT NOT NULL UNIQUE REFERENCES subscription_refund_requests(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  provider_payment_id TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency = 'INR'),
  processed_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
