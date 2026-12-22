-- Billing profiles and immutable tax-document ledger.
-- Forward-only migration. Never edit an already-applied migration.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS billing_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  legal_name TEXT NOT NULL,
  country_code TEXT NOT NULL CHECK (length(country_code) = 2),
  billing_address_json TEXT NOT NULL,
  customer_type TEXT NOT NULL CHECK (customer_type IN ('individual', 'business')),
  tax_id_ciphertext TEXT,
  tax_id_type TEXT,
  tax_id_last4 TEXT,
  tax_id_validation_status TEXT NOT NULL DEFAULT 'unverified'
    CHECK (tax_id_validation_status IN ('unverified', 'valid', 'invalid', 'not_required', 'pending')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS billing_documents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  document_type TEXT NOT NULL CHECK (document_type IN ('tax_invoice', 'export_invoice', 'credit_note')),
  document_number TEXT NOT NULL UNIQUE,
  related_document_id TEXT REFERENCES billing_documents(id) ON DELETE RESTRICT,
  provider_order_id TEXT,
  provider_payment_id TEXT,
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  taxable_amount_minor INTEGER NOT NULL CHECK (taxable_amount_minor >= 0),
  tax_amount_minor INTEGER NOT NULL CHECK (tax_amount_minor >= 0),
  total_amount_minor INTEGER NOT NULL CHECK (total_amount_minor >= 0),
  tax_breakdown_json TEXT NOT NULL,
  seller_snapshot_json TEXT NOT NULL,
  buyer_snapshot_json TEXT NOT NULL,
  declaration_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN ('issued', 'void', 'adjusted')),
  issued_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_billing_documents_user_issued
  ON billing_documents(user_id, issued_at);

CREATE TABLE IF NOT EXISTS billing_refunds (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  provider_refund_id TEXT NOT NULL UNIQUE,
  provider_payment_id TEXT NOT NULL,
  document_id TEXT NOT NULL REFERENCES billing_documents(id) ON DELETE RESTRICT,
  credit_note_id TEXT REFERENCES billing_documents(id) ON DELETE RESTRICT,
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  refund_amount_minor INTEGER NOT NULL CHECK (refund_amount_minor > 0),
  tax_adjustment_minor INTEGER NOT NULL CHECK (tax_adjustment_minor >= 0),
  status TEXT NOT NULL CHECK (status IN ('created', 'processed', 'failed')),
  created_at INTEGER NOT NULL,
  processed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_billing_refunds_user_created
  ON billing_refunds(user_id, created_at);
