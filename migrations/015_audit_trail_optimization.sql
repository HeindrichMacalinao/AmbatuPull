-- [S4-DBA-04] Audit Trail Optimization: Filtered Audit Log Query & Security Context Views (SQLite)
-- Note: SQLite lacks database-level roles and Row-Level Security (RLS).
-- Superadmin read enforcement MUST be validated in the server-side application/API layer
-- using a verified session token (never a client-supplied role parameter).
PRAGMA foreign_keys = ON;
BEGIN;

-- The main migration chain does not create an audit log. Keep the actor ID
-- nullable and without a foreign key so log history survives user deletion.
CREATE TABLE IF NOT EXISTS audit_log (
    audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    user_id INTEGER,
    table_name TEXT NOT NULL,
    record_pk TEXT,
    action TEXT NOT NULL,
    old_values TEXT,
    new_values TEXT,
    stamp TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 1. Required single-column & composite indexes for Superadmin audit filtering
-- Write-cost trade-off: Each extra index adds 1 B-tree update per audit INSERT,
-- justified because audit_log is strictly append-only (no UPDATE/DELETE) and Superadmin queries filter by user/table + time.
CREATE INDEX IF NOT EXISTS idx_audit_log_created_at_desc ON audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_table_name      ON audit_log (table_name);
CREATE INDEX IF NOT EXISTS idx_audit_log_user_id         ON audit_log (user_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_user_created    ON audit_log (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_table_created   ON audit_log (table_name, created_at DESC);

-- 2. Enforce append-only immutability on audit_log (block UPDATE & DELETE)
DROP TRIGGER IF EXISTS trg_audit_log_prevent_update;
CREATE TRIGGER trg_audit_log_prevent_update
BEFORE UPDATE ON audit_log
BEGIN -- trigger body
    SELECT RAISE(ABORT, 'audit_log is append-only: UPDATE operations are prohibited');
END; -- trigger delimiter

DROP TRIGGER IF EXISTS trg_audit_log_prevent_delete;
CREATE TRIGGER trg_audit_log_prevent_delete
BEFORE DELETE ON audit_log
BEGIN -- trigger body
    SELECT RAISE(ABORT, 'audit_log is append-only: DELETE operations are prohibited');
END; -- trigger delimiter

-- 3. Security Context Audit Viewer (never exposes password hashes, tokens, or secrets from app_user)
DROP VIEW IF EXISTS v_audit_log_viewer;
CREATE VIEW v_audit_log_viewer AS
SELECT
    al.audit_id,
    al.created_at,
    strftime('%Y-%m-%d %H:%M:%S', datetime(al.created_at, '+8 hours')) || ' PHT' AS formatted_timestamp_mnl,
    al.user_id,
    COALESCE(NULLIF(TRIM(u.firstName || ' ' || u.lastName), ''), '[DELETED OR SYSTEM USER]') AS actor_name,
    NULL AS actor_username,
    u.email AS actor_email,
    u.role AS actor_role,
    u.status AS actor_status,
    (u.userId IS NULL) AS is_orphaned_user,
    al.table_name AS module_table,
    al.record_pk,
    al.action AS raw_action,
    CASE UPPER(TRIM(COALESCE(al.action, '')))
        WHEN 'INSERT'   THEN 'CREATED'
        WHEN 'CREATED'  THEN 'CREATED'
        WHEN 'UPDATE'   THEN 'EDITED'
        WHEN 'EDITED'   THEN 'EDITED'
        WHEN 'DELETE'   THEN 'DELETED'
        WHEN 'DELETED'  THEN 'DELETED'
        WHEN 'RESTORE'  THEN 'RESTORED'
        WHEN 'RESTORED' THEN 'RESTORED'
        ELSE 'UNKNOWN'
    END AS action_category,
    (
        UPPER(TRIM(COALESCE(al.action, ''))) NOT IN (
            'INSERT', 'CREATED', 'UPDATE', 'EDITED', 'DELETE', 'DELETED', 'RESTORE', 'RESTORED'
        )
    ) AS is_unknown_action,
    al.old_values,
    al.new_values,
    al.stamp
FROM audit_log al
LEFT JOIN app_user u
    ON al.user_id = u.userId;

COMMIT;
