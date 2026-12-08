PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS team_project_share_audit_logs (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  member_user_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('share', 'revoke')),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_team_project_share_audit_owner_project
  ON team_project_share_audit_logs(owner_user_id, project_id, created_at DESC);
