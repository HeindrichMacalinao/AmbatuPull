-- Rollback [S4-DBA-05] Referential Integrity & Deletion Constraint Triggers (PostgreSQL / Supabase)
BEGIN;

DROP TRIGGER IF EXISTS trg_salesdetail_guard_active_sale ON public."SALESDETAIL";
DROP FUNCTION IF EXISTS public.fn_guard_salesdetail_active_sale();
DROP TRIGGER IF EXISTS trg_sales_guard_lifecycle ON public."SALES";
DROP FUNCTION IF EXISTS public.fn_guard_sales_lifecycle();
DROP TRIGGER IF EXISTS trg_employee_protect_sales_ref ON public."EMPLOYEE";
DROP FUNCTION IF EXISTS public.fn_protect_referenced_employee_sales();
DROP TRIGGER IF EXISTS trg_customer_protect_referenced ON public."CUSTOMER";
DROP FUNCTION IF EXISTS public.fn_protect_referenced_customer();

GRANT DELETE ON public."SALES" TO authenticated;
GRANT DELETE ON public."SALESDETAIL" TO authenticated;

COMMIT;
