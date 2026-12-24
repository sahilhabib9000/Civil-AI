-- Pre-launch payment receipts and full-refund request ledger.
-- These are internal commercial records only; not GST/tax invoices or tax credit notes.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS payment_receipts (
  id TEXT PRIMARY KEY,
  receipt_number TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  payment_order_id TEXT NOT NULL REFERENCES payment_orders(id) ON DELETE RESTRICT,
  provider_payment_id TEXT NOT NULL UNIQUE,
  plan_id TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency = 'INR'),
  captured_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_refund_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  payment_order_id TEXT NOT NULL REFERENCES payment_orders(id) ON DELETE RESTRICT,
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

CREATE INDEX IF NOT EXISTS idx_payment_refund_requests_user_created
  ON payment_refund_requests(user_id, created_at);
