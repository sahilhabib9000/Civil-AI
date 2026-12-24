-- Add optional attachments to the durable billing email outbox.
-- Existing email rows remain valid and attachment-free.
ALTER TABLE billing_email_outbox ADD COLUMN attachments_json TEXT;
