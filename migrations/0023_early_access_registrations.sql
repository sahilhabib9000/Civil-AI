CREATE TABLE IF NOT EXISTS early_access_registrations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  country TEXT NOT NULL,
  phone TEXT,
  role TEXT NOT NULL,
  interests_json TEXT NOT NULL,
  suggestion TEXT,
  consent INTEGER NOT NULL DEFAULT 1 CHECK (consent = 1),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_early_access_email
  ON early_access_registrations(lower(email));
CREATE INDEX IF NOT EXISTS idx_early_access_created
  ON early_access_registrations(created_at DESC);
