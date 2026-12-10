-- Rollback [S4-DBA-04] Audit Trail Optimization (SQLite)
BEGIN;

DROP VIEW IF EXISTS v_audit_log_viewer;
DROP TRIGGER IF EXISTS trg_audit_log_prevent_delete;
DROP TRIGGER IF EXISTS trg_audit_log_prevent_update;
DROP INDEX IF EXISTS idx_audit_log_table_created;
DROP INDEX IF EXISTS idx_audit_log_user_created;
DROP INDEX IF EXISTS idx_audit_log_user_id;
DROP INDEX IF EXISTS idx_audit_log_table_name;
DROP INDEX IF EXISTS idx_audit_log_created_at_desc;

COMMIT;
