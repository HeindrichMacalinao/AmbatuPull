-- Rollback [S4-DBA-02] Payment Ledger View, Triggers & Index (PostgreSQL / Supabase)
BEGIN;

DROP VIEW IF EXISTS public.v_sales_balance;
DROP TRIGGER IF EXISTS trg_payment_prevent_delete ON public."PAYMENT";
DROP TRIGGER IF EXISTS trg_payment_validate_write ON public."PAYMENT";
DROP FUNCTION IF EXISTS public.fn_prevent_payment_delete();
DROP FUNCTION IF EXISTS public.fn_validate_payment_write();
DROP INDEX IF EXISTS public.idx_payment_transno_status;

COMMIT;
