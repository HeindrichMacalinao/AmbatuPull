-- [S4-DBA-04] Audit Trail Optimization: Filtered Audit Log Query & Security Context Views (PostgreSQL / Supabase)
BEGIN;

-- 1. Required single-column & composite indexes for Superadmin audit filtering
CREATE INDEX IF NOT EXISTS idx_audit_log_created_at_desc ON public.audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_table_name      ON public.audit_log (table_name);
CREATE INDEX IF NOT EXISTS idx_audit_log_user_id         ON public.audit_log (user_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_user_created    ON public.audit_log (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_table_created   ON public.audit_log (table_name, created_at DESC);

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

-- 3. Server-verified Superadmin helper (resolves auth.uid() against app_user; never trusts client-sent role claims)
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
        WHERE u.user_id = auth.uid()::text
          AND u.role = 'Superadmin'
          AND u.status = 'Active'
    );
$$;

REVOKE ALL ON FUNCTION public.fn_is_superadmin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_is_superadmin() TO authenticated, service_role;

-- 4. Enable Row-Level Security on base audit_log table & revoke direct table privileges
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.audit_log FROM PUBLIC, anon, authenticated;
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

-- 5. Security Context View with security_invoker = true (PostgreSQL 15+)
-- Explicitly excludes password_hash, reset_token, mfa_secret, and any credential fields from app_user.
DROP VIEW IF EXISTS public.v_audit_log_viewer;
CREATE VIEW public.v_audit_log_viewer
WITH (security_invoker = true) AS
SELECT
    al.audit_id,
    al.created_at,
    TO_CHAR(al.created_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM-DD HH24:MI:SS "PHT"') AS formatted_timestamp_mnl,
    al.user_id,
    COALESCE(u.full_name, u.username, '[DELETED OR SYSTEM USER]') AS actor_name,
    u.username AS actor_username,
    u.email AS actor_email,
    u.role AS actor_role,
    u.status AS actor_status,
    (u.user_id IS NULL) AS is_orphaned_user,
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
FROM public.audit_log al
LEFT JOIN public.app_user u
    ON al.user_id = u.user_id;

REVOKE ALL ON public.v_audit_log_viewer FROM PUBLIC, anon;
GRANT SELECT ON public.v_audit_log_viewer TO authenticated, service_role;

-- 6. Parameterized Superadmin Audit Search Function (filters on raw created_at, enforces stable pagination)
CREATE OR REPLACE FUNCTION public.fn_query_audit_logs(
    p_user_id     text DEFAULT NULL,
    p_action      text DEFAULT NULL,
    p_table_name  text DEFAULT NULL,
    p_start_ts    timestamptz DEFAULT NULL,
    p_end_ts      timestamptz DEFAULT NULL,
    p_limit       integer DEFAULT 50,
    p_offset      integer DEFAULT 0
)
RETURNS SETOF public.v_audit_log_viewer
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
    SELECT *
    FROM public.v_audit_log_viewer v
    WHERE (p_user_id IS NULL OR v.user_id = p_user_id)
      AND (p_table_name IS NULL OR v.module_table = p_table_name)
      AND (p_action IS NULL OR v.action_category = UPPER(TRIM(p_action)))
      AND (p_start_ts IS NULL OR v.created_at >= p_start_ts)
      AND (p_end_ts IS NULL OR v.created_at <= p_end_ts)
    ORDER BY v.created_at DESC, v.audit_id DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 500)
    OFFSET GREATEST(COALESCE(p_offset, 0), 0);
$$;

REVOKE ALL ON FUNCTION public.fn_query_audit_logs(text, text, text, timestamptz, timestamptz, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_query_audit_logs(text, text, text, timestamptz, timestamptz, integer, integer) TO authenticated, service_role;

COMMIT;
