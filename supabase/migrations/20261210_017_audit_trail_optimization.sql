-- [S4-DBA-04] Audit Trail Optimization: Filtered Audit Log Query & Security Context Views (PostgreSQL / Supabase)
BEGIN;

-- 1. Required single-column & composite indexes for Superadmin audit filtering
CREATE INDEX IF NOT EXISTS idx_audit_log_created_at_desc ON public.audit_log ("timestamp" DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_table_name      ON public.audit_log (entity);
CREATE INDEX IF NOT EXISTS idx_audit_log_user_id         ON public.audit_log (actor);
CREATE INDEX IF NOT EXISTS idx_audit_log_user_created    ON public.audit_log (actor, "timestamp" DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_table_created   ON public.audit_log (entity, "timestamp" DESC, id DESC);

-- 2. Enforce append-only immutability on audit_log even for privileged roles
CREATE OR REPLACE FUNCTION public.fn_audit_log_immutable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'audit_log is strictly append-only: % operations are prohibited', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_log_immutable ON public.audit_log;
CREATE TRIGGER trg_audit_log_immutable
BEFORE UPDATE OR DELETE ON public.audit_log
FOR EACH ROW
EXECUTE FUNCTION public.fn_audit_log_immutable();

-- 3. Resolve the signed Supabase JWT email to the application's integer-keyed user row.
CREATE OR REPLACE FUNCTION public.fn_is_superadmin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.app_user u
        WHERE auth.uid() IS NOT NULL
          AND lower(u."email") = lower(auth.jwt() ->> 'email')
          AND u."role" = 'Superadmin'
          AND u."status" = 'Active'
    );
$$;

REVOKE ALL ON FUNCTION public.fn_is_superadmin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_is_superadmin() TO authenticated, service_role;

-- 4. Enable Row-Level Security on base audit_log table & revoke direct table privileges
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log FORCE ROW LEVEL SECURITY;

GRANT SELECT ON public.audit_log TO authenticated;
GRANT SELECT, INSERT ON public.audit_log TO service_role;

DROP POLICY IF EXISTS p_audit_log_superadmin_select ON public.audit_log;
CREATE POLICY p_audit_log_superadmin_select
ON public.audit_log
FOR SELECT
TO authenticated
USING (public.fn_is_superadmin());

-- Allow database triggers / service_role inserts without exposing direct client writes
DROP POLICY IF EXISTS p_audit_log_service_insert ON public.audit_log;
CREATE POLICY p_audit_log_service_insert
ON public.audit_log
FOR INSERT
TO service_role
WITH CHECK (true);

-- 5. Security Context View with security_invoker = true (PostgreSQL 15+).
-- The view uses only safe app_user fields; the base table has no username column.
DROP VIEW IF EXISTS public.v_audit_log_viewer;
CREATE VIEW public.v_audit_log_viewer
WITH (security_invoker = true) AS
SELECT
    al.id AS audit_id,
    al."timestamp" AS created_at,
    TO_CHAR(al."timestamp" AT TIME ZONE 'Asia/Manila', 'YYYY-MM-DD HH24:MI:SS "PHT"') AS formatted_timestamp_mnl,
    al.actor AS performed_by,
    COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', u."firstName", u."lastName")), ''), al.actor, '[DELETED OR SYSTEM USER]') AS actor_name,
    NULL::text AS actor_username,
    COALESCE(u."email", CASE WHEN POSITION('@' IN al.actor) > 0 THEN al.actor END) AS actor_email,
    u."role" AS actor_role,
    u."status" AS actor_status,
    (u."userId" IS NULL) AS is_orphaned_user,
    al.entity AS module_table,
    al."entityId" AS record_pk,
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
    al.details -> 'before' AS old_values,
    al.details -> 'after' AS new_values,
    al."timestamp" AS stamp
FROM public.audit_log al
LEFT JOIN public.app_user u
    ON lower(u."email") = lower(al.actor);

REVOKE ALL ON public.v_audit_log_viewer FROM PUBLIC, anon;
GRANT SELECT ON public.v_audit_log_viewer TO authenticated, service_role;

-- 6. Parameterized Superadmin Audit Search Function (filters on raw created_at, enforces stable pagination)
CREATE OR REPLACE FUNCTION public.fn_query_audit_logs(
    p_actor       text DEFAULT NULL,
    p_action      text DEFAULT NULL,
    p_table_name  text DEFAULT NULL,
    p_start_ts    timestamptz DEFAULT NULL,
    p_end_ts      timestamptz DEFAULT NULL,
    p_limit       integer DEFAULT 50,
    p_offset      integer DEFAULT 0
)
RETURNS SETOF public.v_audit_log_viewer
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 500);
    v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
    IF p_actor IS NOT NULL THEN
        RETURN QUERY
        SELECT v.*
        FROM public.v_audit_log_viewer v
        WHERE v.performed_by = p_actor
          AND v.module_table = COALESCE(p_table_name, v.module_table)
          AND v.action_category = COALESCE(UPPER(TRIM(p_action)), v.action_category)
          AND v.created_at >= COALESCE(p_start_ts, '-infinity'::timestamptz)
          AND v.created_at <= COALESCE(p_end_ts, 'infinity'::timestamptz)
        ORDER BY v.created_at DESC, v.audit_id DESC
        LIMIT v_limit
        OFFSET v_offset;
    ELSIF p_table_name IS NOT NULL THEN
        RETURN QUERY
        SELECT v.*
        FROM public.v_audit_log_viewer v
        WHERE v.module_table = p_table_name
          AND v.action_category = COALESCE(UPPER(TRIM(p_action)), v.action_category)
          AND v.created_at >= COALESCE(p_start_ts, '-infinity'::timestamptz)
          AND v.created_at <= COALESCE(p_end_ts, 'infinity'::timestamptz)
        ORDER BY v.created_at DESC, v.audit_id DESC
        LIMIT v_limit
        OFFSET v_offset;
    ELSE
        RETURN QUERY
        SELECT v.*
        FROM public.v_audit_log_viewer v
        WHERE v.action_category = COALESCE(UPPER(TRIM(p_action)), v.action_category)
          AND v.created_at >= COALESCE(p_start_ts, '-infinity'::timestamptz)
          AND v.created_at <= COALESCE(p_end_ts, 'infinity'::timestamptz)
        ORDER BY v.created_at DESC, v.audit_id DESC
        LIMIT v_limit
        OFFSET v_offset;
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_query_audit_logs(text, text, text, timestamptz, timestamptz, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_query_audit_logs(text, text, text, timestamptz, timestamptz, integer, integer) TO authenticated, service_role;

COMMIT;
