-- Read-only Production D1 migration history. This file must never contain writes.
SELECT 'APPLIED_MIGRATION' AS check_type, name AS object_name, CAST(applied_at AS TEXT) AS details
FROM d1_migrations
ORDER BY name;
