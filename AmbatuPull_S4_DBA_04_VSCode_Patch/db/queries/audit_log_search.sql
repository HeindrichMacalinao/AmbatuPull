-- [S4-DBA-04] Parameterized Superadmin Audit Log Query
-- Usage (SQLite): Bind :userId, :action, :tableName, :startTs, :endTs, :limit, :offset
-- Usage (PostgreSQL): SELECT * FROM public.fn_query_audit_logs($1, $2, $3, $4, $5, $6, $7);
-- Notes:
--   - Filters on raw `created_at` (never the formatted Asia/Manila string) to preserve index scans.
--   - Enforces deterministic keyset/offset sort: created_at DESC, audit_id DESC.
--   - Clamps :limit to [1, 500] and :offset >= 0.
SELECT
    audit_id,
    created_at,
    formatted_timestamp_mnl,
    user_id,
    actor_name,
    actor_username,
    actor_email,
    actor_role,
    actor_status,
    is_orphaned_user,
    module_table,
    record_pk,
    raw_action,
    action_category,
    is_unknown_action,
    old_values,
    new_values,
    stamp
FROM v_audit_log_viewer
WHERE (:userId IS NULL OR user_id = :userId)
  AND (:tableName IS NULL OR module_table = :tableName)
  AND (:action IS NULL OR action_category = UPPER(TRIM(:action)))
  AND (:startTs IS NULL OR created_at >= :startTs)
  AND (:endTs IS NULL OR created_at <= :endTs)
ORDER BY created_at DESC, audit_id DESC
LIMIT CASE
    WHEN :limit IS NULL THEN 50
    WHEN :limit < 1 THEN 1
    WHEN :limit > 500 THEN 500
    ELSE :limit
END
OFFSET CASE
    WHEN :offset IS NULL OR :offset < 0 THEN 0
    ELSE :offset
END;
