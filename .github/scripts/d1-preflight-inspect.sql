-- Read-only Production D1 diagnostics. This file must never contain writes.
SELECT 'APPLIED_MIGRATION' AS check_type, name AS object_name, CAST(applied_at AS TEXT) AS details
FROM d1_migrations
ORDER BY name;

SELECT 'TEAM_SCHEMA' AS check_type, name AS object_name, sql AS details
FROM sqlite_master
WHERE type IN ('table','index')
  AND (tbl_name = 'team_members' OR tbl_name = 'team_invitations')
ORDER BY type, name;
