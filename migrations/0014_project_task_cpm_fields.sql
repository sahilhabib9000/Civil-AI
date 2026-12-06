-- Persist task duration and finish-to-start dependency links for CPM scheduling.
ALTER TABLE premium_project_tasks ADD COLUMN duration_days INTEGER NOT NULL DEFAULT 1;
ALTER TABLE premium_project_tasks ADD COLUMN dependencies_json TEXT NOT NULL DEFAULT '[]';
