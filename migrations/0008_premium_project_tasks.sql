-- Premium project tasks with due dates and status tracking.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS premium_project_tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES premium_projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  due_date TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','in_progress','completed')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_project_tasks_project_due
  ON premium_project_tasks(project_id, due_date, status);
CREATE INDEX IF NOT EXISTS idx_project_tasks_user
  ON premium_project_tasks(user_id, project_id);
