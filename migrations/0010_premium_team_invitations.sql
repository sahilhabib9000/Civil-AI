-- Secure, one-time Premium team invitations and owner-scoped memberships.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS team_invitations (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending','accepted','revoked','expired')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  accepted_at INTEGER,
  accepted_user_id TEXT REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_team_invites_owner_status
  ON team_invitations(owner_user_id, status, expires_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_team_invites_pending_email
  ON team_invitations(owner_user_id, email) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS team_members (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invitation_id TEXT NOT NULL UNIQUE REFERENCES team_invitations(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('active','removed')),
  created_at INTEGER NOT NULL,
  UNIQUE(owner_user_id, member_user_id),
  CHECK (owner_user_id <> member_user_id)
);

CREATE INDEX IF NOT EXISTS idx_team_members_owner_status
  ON team_members(owner_user_id, status);

CREATE INDEX IF NOT EXISTS idx_team_members_member_status
  ON team_members(member_user_id, status);
