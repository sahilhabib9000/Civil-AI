PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS premium_project_shares (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES premium_projects(id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL DEFAULT 'viewer' CHECK (permission IN ('viewer')),
  created_at INTEGER NOT NULL,
  UNIQUE(project_id, member_user_id),
  CHECK(owner_user_id <> member_user_id)
);

CREATE INDEX IF NOT EXISTS idx_premium_project_shares_member
  ON premium_project_shares(member_user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_premium_project_shares_owner
  ON premium_project_shares(owner_user_id, project_id);
