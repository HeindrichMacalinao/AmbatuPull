-- Rollback [S4-DBA-04] Audit Trail Optimization (PostgreSQL / Supabase)
BEGIN;

DROP FUNCTION IF EXISTS public.fn_query_audit_logs(text, text, text, timestamptz, timestamptz, integer, integer);
DROP VIEW IF EXISTS public.v_audit_log_viewer;
DROP POLICY IF EXISTS p_audit_log_service_insert ON public.audit_log;
DROP POLICY IF EXISTS p_audit_log_superadmin_select ON public.audit_log;
ALTER TABLE public.audit_log NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log DISABLE ROW LEVEL SECURITY;
DROP FUNCTION IF EXISTS public.fn_is_superadmin();
DROP TRIGGER IF EXISTS trg_audit_log_immutable ON public.audit_log;
DROP FUNCTION IF EXISTS public.fn_audit_log_immutable();
DROP INDEX IF EXISTS public.idx_audit_log_table_created;
DROP INDEX IF EXISTS public.idx_audit_log_user_created;
DROP INDEX IF EXISTS public.idx_audit_log_user_id;
DROP INDEX IF EXISTS public.idx_audit_log_table_name;
DROP INDEX IF EXISTS public.idx_audit_log_created_at_desc;

COMMIT;
