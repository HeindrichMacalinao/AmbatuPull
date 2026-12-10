-- Verification Script for [S4-DBA-04]
-- Uses the application's audit_log contract: performedBy, action, tableName,
-- recordId, details, timestamp. The companion Node test validates these query
-- variants and exercises the append-only triggers with expected-error checks.
-- All fixture data is rolled back.

PRAGMA foreign_keys = ON;
BEGIN TRANSACTION;

-- 1. Confirm all expected indexes exist on the application audit table.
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

-- 2. Confirm v_audit_log_viewer does not expose password/secret columns.
SELECT COUNT(*) AS exposed_secret_columns
FROM pragma_table_info('v_audit_log_viewer')
WHERE LOWER(name) LIKE '%pass%'
   OR LOWER(name) LIKE '%hash%'
   OR LOWER(name) LIKE '%token%'
   OR LOWER(name) LIKE '%secret%';
-- Expected: 0

-- 3. Add isolated application users and audit records using the supported schema.
INSERT INTO app_user
    (userId, firstName, lastName, email, passwordHash, role, status, stamp)
VALUES
    (99001, 'Super', 'Admin', 'sa@ambatu.local', 'TEST_ONLY', 'Superadmin', 'Active', 'CREATED verify'),
    (99002, 'Former', 'Staff', 'old@ambatu.local', 'TEST_ONLY', 'Admin', 'Inactive', 'CREATED verify');

SELECT set_audit_user('sa@ambatu.local');
INSERT INTO audit_log
    (id, performedBy, action, tableName, recordId, details, timestamp)
VALUES
    (990001, 'sa@ambatu.local', 'CREATED',       'SALES',    'T-100', '{"after":{"status":"Active"}}',  '2026-11-28 00:00:00'),
    (990004, 'sa@ambatu.local', 'RESTORED',      'CUSTOMER', 'C-01',  '{"before":{"status":"Inactive"},"after":{"status":"Active"}}', '2026-11-28 03:15:00'),
    (990005, 'sa@ambatu.local', 'RIGHTS_UPDATED','USER',     'U-100', NULL, '2026-11-28 04:00:00'),
    (990006, 'sa@ambatu.local', 'BLOCKED',       'USER',     'U-101', NULL, '2026-11-28 04:15:00'),
    (990007, 'sa@ambatu.local', 'UNBLOCKED',     'USER',     'U-101', NULL, '2026-11-28 04:30:00');

SELECT set_audit_user('old@ambatu.local');
INSERT INTO audit_log
    (id, performedBy, action, tableName, recordId, details, timestamp)
VALUES
    (990002, 'old@ambatu.local', 'EDITED', 'PAYMENT', 'OR-50',
     '{"before":{"amount":10},"after":{"amount":20}}', '2026-11-28 01:30:00');

SELECT set_audit_user('missing@ambatu.local');
INSERT INTO audit_log
    (id, performedBy, action, tableName, recordId, details, timestamp)
VALUES
    (990003, 'missing@ambatu.local', 'DELETED', 'CUSTOMER', 'C-01',
     '{"before":{"status":"Active"}}', '2026-11-28 02:45:00');

-- 4. Check action classification, left-joined users, and +08:00 formatting.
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
WHERE audit_id BETWEEN 990001 AND 990007
ORDER BY created_at DESC, audit_id DESC;
-- Expected: valid actions map to CREATED, EDITED, DELETED, RESTORED; orphaned
-- actors remain visible; every supported action has is_unknown_action = 0.

-- 5. Confirm the application actor filter uses the integer-independent actor value.
SELECT COUNT(*) AS combined_filter_matches
FROM v_audit_log_viewer
WHERE audit_id BETWEEN 990001 AND 990007
  AND performed_by = 'sa@ambatu.local'
  AND module_table = 'SALES'
  AND action_category = 'CREATED'
  AND created_at >= '2026-11-28 00:00:00'
  AND created_at <= '2026-11-28 00:00:00';
-- Expected: 1

-- 6. Confirm each filtering pattern has a matching composite-index search path.
EXPLAIN QUERY PLAN
SELECT audit_id, created_at
FROM v_audit_log_viewer
WHERE performed_by = 'sa@ambatu.local'
  AND created_at >= '2026-11-28 00:00:00'
  AND created_at <= '2026-11-29 00:00:00'
ORDER BY created_at DESC, audit_id DESC
LIMIT 50;

EXPLAIN QUERY PLAN
SELECT audit_id, created_at
FROM v_audit_log_viewer
WHERE module_table = 'SALES'
  AND created_at >= '2026-11-28 00:00:00'
  AND created_at <= '2026-11-29 00:00:00'
ORDER BY created_at DESC, audit_id DESC
LIMIT 50;

EXPLAIN QUERY PLAN
SELECT audit_id, created_at
FROM v_audit_log_viewer
WHERE created_at >= '2026-11-28 00:00:00'
  AND created_at <= '2026-11-29 00:00:00'
ORDER BY created_at DESC, audit_id DESC
LIMIT 50;
-- Expected: idx_audit_log_user_created, idx_audit_log_table_created, and
-- idx_audit_log_created_at_desc are used respectively, without a temp sort.

ROLLBACK;
