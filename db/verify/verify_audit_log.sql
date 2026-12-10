-- Verification Script for [S4-DBA-04]
-- Tests:
--   1. Required single & composite indexes exist on audit_log
--   2. v_audit_log_viewer excludes secrets and classifies CREATED, EDITED, DELETED, RESTORED, and UNKNOWN actions
--   3. LEFT JOIN preserves deleted/inactive/orphaned user logs
--   4. Single & combined filtering + Asia/Manila timestamp formatting + stable pagination
--   5. EXPLAIN QUERY PLAN confirms index usage on raw created_at / user_id / table_name
--   6. Leaves zero test data behind via ROLLBACK

PRAGMA foreign_keys = ON;
BEGIN TRANSACTION;

-- 1. Confirm indexes exist on audit_log
SELECT name
FROM sqlite_master
WHERE type = 'index'
  AND tbl_name = 'audit_log'
  AND name IN (
      'idx_audit_log_created_at_desc',
      'idx_audit_log_table_name',
      'idx_audit_log_user_id',
      'idx_audit_log_user_created',
      'idx_audit_log_table_created'
  )
ORDER BY name;
-- Expected: 5 index rows

-- 2. Confirm v_audit_log_viewer does not expose password/secret columns
SELECT COUNT(*) AS exposed_secret_columns
FROM pragma_table_info('v_audit_log_viewer')
WHERE LOWER(name) LIKE '%pass%'
   OR LOWER(name) LIKE '%hash%'
   OR LOWER(name) LIKE '%token%'
   OR LOWER(name) LIKE '%secret%';
-- Expected: 0

-- 3. Insert isolated test users & audit_log entries using the application schema.
INSERT INTO app_user (userId, firstName, lastName, email, passwordHash, role, status, stamp) VALUES
(99001, 'Super',  'Admin',  'sa@ambatu.local',  'TEST_ONLY', 'Superadmin', 'Active',   'CREATED verify 2026-11-28'),
(99002, 'Former', 'Staff',  'old@ambatu.local','TEST_ONLY', 'Admin',      'Inactive', 'CREATED verify 2026-11-28');

INSERT INTO audit_log (audit_id, created_at, user_id, table_name, record_pk, action, old_values, new_values, stamp) VALUES
(990001, '2026-11-28 00:00:00', 99001, 'SALES',    'T-100', 'INSERT',   NULL, '{"status":"Active"}', 'CREATED verify'),
(990002, '2026-11-28 01:30:00', 99002, 'PAYMENT',  'OR-50', 'UPDATE',   '{"amount":10}', '{"amount":20}', 'UPDATED verify'),
(990003, '2026-11-28 02:45:00', 99999, 'CUSTOMER', 'C-01',  'DELETE',   '{"status":"Active"}', '{"status":"Inactive"}', 'DELETED verify'),
(990004, '2026-11-28 03:15:00', 99001, 'CUSTOMER', 'C-01',  'RESTORED', '{"status":"Inactive"}', '{"status":"Active"}', 'RESTORED verify'),
(990005, '2026-11-28 04:00:00', 99001, 'SALES',    'T-101', 'PURGE_X',  NULL, NULL, 'CUSTOM verify');

-- 4. Verify action classification, orphaned user LEFT JOIN, and Asia/Manila (+08:00) formatting
SELECT
    audit_id,
    formatted_timestamp_mnl,
    actor_name,
    is_orphaned_user,
    module_table,
    raw_action,
    action_category,
    is_unknown_action
FROM v_audit_log_viewer
WHERE audit_id BETWEEN 990001 AND 990005
ORDER BY created_at DESC, audit_id DESC;
/* Expected rows:
   990005 | 2026-11-28 12:00:00 PHT | Super Admin              | 0 | SALES    | PURGE_X  | UNKNOWN  | 1
   990004 | 2026-11-28 11:15:00 PHT | Super Admin              | 0 | CUSTOMER | RESTORED | RESTORED | 0
   990003 | 2026-11-28 10:45:00 PHT | [DELETED OR SYSTEM USER] | 1 | CUSTOMER | DELETE   | DELETED  | 0
   990002 | 2026-11-28 09:30:00 PHT | Former Staff             | 0 | PAYMENT  | UPDATE   | EDITED   | 0
   990001 | 2026-11-28 08:00:00 PHT | Super Admin              | 0 | SALES    | INSERT   | CREATED  | 0
*/

-- 5. Verify combined filter (user + table + action + inclusive boundary date range)
SELECT COUNT(*) AS combined_filter_matches
FROM v_audit_log_viewer
WHERE audit_id BETWEEN 990001 AND 990005
  AND user_id = 99001
  AND module_table = 'SALES'
  AND action_category = 'CREATED'
  AND created_at >= '2026-11-28 00:00:00'
  AND created_at <= '2026-11-28 00:00:00';
-- Expected: 1

-- 6. Verify EXPLAIN QUERY PLAN uses composite / single indexes on raw created_at
EXPLAIN QUERY PLAN
SELECT *
FROM v_audit_log_viewer
WHERE user_id = 'U-SA01'
  AND created_at >= '2026-11-28 00:00:00'
ORDER BY created_at DESC, audit_id DESC
LIMIT 50;

ROLLBACK;
