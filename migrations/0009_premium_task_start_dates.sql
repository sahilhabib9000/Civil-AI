-- Add a planned start date to Premium project tasks for scheduling and Gantt views.
ALTER TABLE premium_project_tasks ADD COLUMN start_date TEXT;
CREATE INDEX IF NOT EXISTS idx_project_tasks_project_schedule
  ON premium_project_tasks(project_id, start_date, due_date);
