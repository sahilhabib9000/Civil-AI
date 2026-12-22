-- Store complete billing profile as authenticated ciphertext.
-- Forward-only migration. Do not edit migrations already applied.
ALTER TABLE billing_profiles ADD COLUMN profile_ciphertext TEXT;
