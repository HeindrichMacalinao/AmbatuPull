-- [S4-DBA-04] Parameterized Superadmin Audit Log Query
-- Usage (SQLite): choose exactly one query by the most selective supplied filter:
--   actor present -> ACTOR query; otherwise table present -> TABLE query; else -> RECENT query.
-- Bind :actor, :action, :tableName, :startTs, :endTs, :limit, :offset.
-- Usage (PostgreSQL): SELECT * FROM public.fn_query_audit_logs($1, $2, $3, $4, $5, $6, $7);
-- Notes:
--   - Each statement has a direct equality predicate on its leading composite-index column.
--   - Filters use raw timestamps, and ordering matches the indexes (timestamp DESC, id DESC).
--   - LIMIT accepts only an integer binding; invalid types return no rows.

-- QUERY: ACTOR
SELECT
    audit_id, created_at, formatted_timestamp_mnl, performed_by,
    actor_name, actor_username, actor_email, actor_role, actor_status,
    is_orphaned_user, module_table, record_pk, raw_action, action_category,
    is_unknown_action, old_values, new_values, stamp
FROM v_audit_log_viewer
WHERE performed_by = :actor
  AND module_table = COALESCE(:tableName, module_table)
  AND action_category = COALESCE(UPPER(TRIM(:action)), action_category)
  AND created_at >= COALESCE(:startTs, '')
  AND created_at <= COALESCE(:endTs, '9999-12-31 23:59:59')
ORDER BY created_at DESC, audit_id DESC
LIMIT CASE
    WHEN :limit IS NULL THEN 50
    WHEN typeof(:limit) NOT IN ('integer', 'real')
      OR :limit != CAST(:limit AS INTEGER) THEN 0
    WHEN :limit < 1 THEN 1
    WHEN :limit > 500 THEN 500
    ELSE :limit
END
OFFSET CASE
    WHEN :offset IS NULL THEN 0
    WHEN typeof(:offset) NOT IN ('integer', 'real')
      OR :offset != CAST(:offset AS INTEGER) OR :offset < 0 THEN 0
    ELSE :offset
END;

-- QUERY: TABLE (use only when :actor is NULL and :tableName is supplied)
SELECT
    audit_id, created_at, formatted_timestamp_mnl, performed_by,
    actor_name, actor_username, actor_email, actor_role, actor_status,
    is_orphaned_user, module_table, record_pk, raw_action, action_category,
    is_unknown_action, old_values, new_values, stamp
FROM v_audit_log_viewer
WHERE module_table = :tableName
  AND action_category = COALESCE(UPPER(TRIM(:action)), action_category)
  AND created_at >= COALESCE(:startTs, '')
  AND created_at <= COALESCE(:endTs, '9999-12-31 23:59:59')
ORDER BY created_at DESC, audit_id DESC
LIMIT CASE
    WHEN :limit IS NULL THEN 50
    WHEN typeof(:limit) NOT IN ('integer', 'real')
      OR :limit != CAST(:limit AS INTEGER) THEN 0
    WHEN :limit < 1 THEN 1
    WHEN :limit > 500 THEN 500
    ELSE :limit
END
OFFSET CASE
    WHEN :offset IS NULL THEN 0
    WHEN typeof(:offset) NOT IN ('integer', 'real')
      OR :offset != CAST(:offset AS INTEGER) OR :offset < 0 THEN 0
    ELSE :offset
END;

-- QUERY: RECENT (use when both :actor and :tableName are NULL)
SELECT
    audit_id, created_at, formatted_timestamp_mnl, performed_by,
    actor_name, actor_username, actor_email, actor_role, actor_status,
    is_orphaned_user, module_table, record_pk, raw_action, action_category,
    is_unknown_action, old_values, new_values, stamp
FROM v_audit_log_viewer
WHERE action_category = COALESCE(UPPER(TRIM(:action)), action_category)
  AND created_at >= COALESCE(:startTs, '')
  AND created_at <= COALESCE(:endTs, '9999-12-31 23:59:59')
ORDER BY created_at DESC, audit_id DESC
LIMIT CASE
    WHEN :limit IS NULL THEN 50
    WHEN typeof(:limit) NOT IN ('integer', 'real')
      OR :limit != CAST(:limit AS INTEGER) THEN 0
    WHEN :limit < 1 THEN 1
    WHEN :limit > 500 THEN 500
    ELSE :limit
END
OFFSET CASE
    WHEN :offset IS NULL THEN 0
    WHEN typeof(:offset) NOT IN ('integer', 'real')
      OR :offset != CAST(:offset AS INTEGER) OR :offset < 0 THEN 0
    ELSE :offset
END;
