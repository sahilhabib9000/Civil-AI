-- User-owned Premium project tracker.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS premium_projects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','archived','completed')),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_premium_projects_user_status_updated
  ON premium_projects(user_id, status, updated_at);
