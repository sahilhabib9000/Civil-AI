-- Billing ledger idempotency guards. Forward-only migration.
-- One immutable billing document per captured provider payment.
CREATE UNIQUE INDEX IF NOT EXISTS idx_billing_documents_provider_payment_unique
  ON billing_documents(provider_payment_id)
  WHERE provider_payment_id IS NOT NULL;

-- A credit note cannot be attached to more than one refund record.
CREATE UNIQUE INDEX IF NOT EXISTS idx_billing_refunds_credit_note_unique
  ON billing_refunds(credit_note_id)
  WHERE credit_note_id IS NOT NULL;
