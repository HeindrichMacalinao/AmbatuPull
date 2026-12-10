-- [S4-DBA-04] Audit Trail Optimization: Filtered Audit Log Query & Security Context Views (SQLite)
-- Note: SQLite lacks database-level roles and Row-Level Security (RLS).
-- Superadmin read enforcement MUST be validated in the server-side application/API layer
-- using a verified session token (never a client-supplied role parameter).
PRAGMA foreign_keys = ON;
BEGIN;

-- Match the existing application audit contract used by HopeERP.db and services.
CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    performedBy VARCHAR(100) NOT NULL
        CHECK (length(trim(performedBy)) BETWEEN 1 AND 100),
    action VARCHAR(50) NOT NULL
        CHECK (action IN ('CREATED','EDITED','DELETED','RESTORED',
                          'RIGHTS_UPDATED','BLOCKED','UNBLOCKED')),
    tableName VARCHAR(50) NOT NULL,
    recordId VARCHAR(50) NOT NULL,
    details TEXT CHECK (details IS NULL OR json_valid(details)),
    timestamp TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 1. Required single-column & composite indexes for Superadmin audit filtering
-- Write-cost trade-off: Each extra index adds 1 B-tree update per audit INSERT,
-- justified because audit_log is append-only and Superadmin searches filter by actor/table + time.
CREATE INDEX IF NOT EXISTS idx_audit_log_created_at_desc ON audit_log (timestamp DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_table_name      ON audit_log (tableName);
CREATE INDEX IF NOT EXISTS idx_audit_log_user_id         ON audit_log (performedBy);
CREATE INDEX IF NOT EXISTS idx_audit_log_user_created    ON audit_log (performedBy, timestamp DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_table_created   ON audit_log (tableName, timestamp DESC, id DESC);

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
    al.id AS audit_id,
    al.timestamp AS created_at,
    strftime('%Y-%m-%d %H:%M:%S', datetime(al.timestamp, '+8 hours')) || ' PHT' AS formatted_timestamp_mnl,
    al.performedBy AS performed_by,
    COALESCE(NULLIF(TRIM(u.firstName || ' ' || u.lastName), ''), al.performedBy, '[DELETED OR SYSTEM USER]') AS actor_name,
    NULL AS actor_username,
    COALESCE(u.email, CASE WHEN instr(al.performedBy, '@') > 0 THEN al.performedBy END) AS actor_email,
    u.role AS actor_role,
    u.status AS actor_status,
    (u.userId IS NULL) AS is_orphaned_user,
    al.tableName AS module_table,
    al.recordId AS record_pk,
    al.action AS raw_action,
    CASE UPPER(TRIM(COALESCE(al.action, '')))
        WHEN 'INSERT'   THEN 'CREATED'
        WHEN 'CREATED'  THEN 'CREATED'
        WHEN 'UPDATE'   THEN 'EDITED'
        WHEN 'EDITED'   THEN 'EDITED'
        WHEN 'RIGHTS_UPDATED' THEN 'EDITED'
        WHEN 'BLOCKED'  THEN 'EDITED'
        WHEN 'UNBLOCKED' THEN 'EDITED'
        WHEN 'DELETE'   THEN 'DELETED'
        WHEN 'DELETED'  THEN 'DELETED'
        WHEN 'RESTORE'  THEN 'RESTORED'
        WHEN 'RESTORED' THEN 'RESTORED'
        ELSE 'UNKNOWN'
    END AS action_category,
    (
        UPPER(TRIM(COALESCE(al.action, ''))) NOT IN (
            'INSERT', 'CREATED', 'UPDATE', 'EDITED', 'RIGHTS_UPDATED', 'BLOCKED',
            'UNBLOCKED', 'DELETE', 'DELETED', 'RESTORE', 'RESTORED'
        )
    ) AS is_unknown_action,
    CASE WHEN json_valid(al.details) THEN json_extract(al.details, '$.before') END AS old_values,
    CASE WHEN json_valid(al.details) THEN json_extract(al.details, '$.after') END AS new_values,
    al.timestamp AS stamp
FROM audit_log al
LEFT JOIN app_user u
    ON lower(u.email) = lower(al.performedBy);

COMMIT;
