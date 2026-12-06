-- Remove the redundant pending-invitation unique index created by the
-- overlapping 0010 Team invitation migrations.
-- Keep idx_team_invites_pending_email, which enforces the same owner/email
-- uniqueness rule for rows whose status is 'pending'.
-- This is a forward-only cleanup; do not edit or remove applied migrations.

DROP INDEX IF EXISTS idx_team_invitations_pending_email;
