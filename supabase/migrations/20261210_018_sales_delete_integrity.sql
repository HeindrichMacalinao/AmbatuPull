-- [S4-DBA-05] Referential Integrity & Deletion Constraint Triggers (PostgreSQL / Supabase)
BEGIN;

DO $preflight$
DECLARE
    v_sales_key text;
BEGIN
    SELECT column_name INTO v_sales_key
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'SALES'
      AND column_name IN ('transNo', 'saleNo')
    ORDER BY CASE column_name WHEN 'transNo' THEN 0 ELSE 1 END
    LIMIT 1;

    IF v_sales_key IS NULL THEN
        RAISE EXCEPTION 'S4-DBA-05 requires SALES.transNo or SALES.saleNo';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'SALES' AND column_name = 'custNo'
    ) OR NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'SALES' AND column_name = 'status'
    ) OR NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'SALES' AND column_name = 'stamp'
    ) OR NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'CUSTOMER' AND column_name = 'custNo'
    ) OR NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'CUSTOMER' AND column_name = 'status'
    ) OR NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'EMPLOYEE' AND column_name = 'empNo'
    ) OR NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'EMPLOYEE' AND column_name = 'status'
    ) OR NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'SALESDETAIL' AND column_name = v_sales_key
    ) OR NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'SALESDETAIL' AND column_name = 'status'
    ) OR NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'PAYMENT' AND column_name = v_sales_key
    ) OR NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'PAYMENT' AND column_name = 'status'
    ) THEN
        RAISE EXCEPTION 'S4-DBA-05 preflight failed: expected sales, customer, employee, detail, and payment columns are missing or incompatible';
    END IF;
END
$preflight$;

-- Preserve each deployment's existing FK definitions. The guards below block
-- destructive parent changes without relying on generated constraint names.

CREATE OR REPLACE FUNCTION public.fn_protect_referenced_customer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF EXISTS (SELECT 1 FROM public."SALES" WHERE "custNo" = OLD."custNo") THEN
            RAISE EXCEPTION USING ERRCODE = '23503',
                MESSAGE = 'Cannot delete customer: customer is referenced by existing sales records';
        END IF;
        RETURN OLD;
    END IF;

    IF NEW."custNo" IS DISTINCT FROM OLD."custNo" AND EXISTS (
        SELECT 1 FROM public."SALES" WHERE "custNo" = OLD."custNo"
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '23503',
            MESSAGE = 'Cannot modify custNo: customer is referenced by existing sales records';
    END IF;

    IF OLD."status" = 'Active' AND NEW."status" = 'Inactive' AND EXISTS (
        SELECT 1 FROM public."SALES" WHERE "custNo" = OLD."custNo"
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '23514',
            MESSAGE = 'Cannot deactivate customer: customer is referenced by existing sales records';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_customer_protect_referenced ON public."CUSTOMER";
CREATE TRIGGER trg_customer_protect_referenced
BEFORE UPDATE OR DELETE ON public."CUSTOMER"
FOR EACH ROW
EXECUTE FUNCTION public.fn_protect_referenced_customer();

CREATE OR REPLACE FUNCTION public.fn_protect_referenced_employee_sales()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_linked_sales boolean;
    v_emp_no text;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'SALES' AND column_name = 'empNo'
    ) THEN
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        END IF;
        RETURN NEW;
    END IF;

    v_emp_no := OLD."empNo"::text;
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public."SALES" WHERE "empNo"::text = $1)'
        INTO v_linked_sales USING v_emp_no;

    IF TG_OP = 'DELETE' THEN
        IF v_linked_sales THEN
            RAISE EXCEPTION USING ERRCODE = '23503',
                MESSAGE = 'Cannot delete employee: employee is referenced by existing sales records';
        END IF;
        RETURN OLD;
    END IF;

    IF NEW."empNo" IS DISTINCT FROM OLD."empNo" AND v_linked_sales THEN
        RAISE EXCEPTION USING ERRCODE = '23503',
            MESSAGE = 'Cannot modify empNo: employee is referenced by existing sales records';
    END IF;

    IF OLD."status" = 'Active' AND NEW."status" = 'Inactive' AND v_linked_sales THEN
        RAISE EXCEPTION USING ERRCODE = '23514',
            MESSAGE = 'Cannot deactivate employee: employee is referenced by existing sales records';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_employee_protect_sales_ref ON public."EMPLOYEE";
CREATE TRIGGER trg_employee_protect_sales_ref
BEFORE UPDATE OR DELETE ON public."EMPLOYEE"
FOR EACH ROW
EXECUTE FUNCTION public.fn_protect_referenced_employee_sales();

CREATE OR REPLACE FUNCTION public.fn_guard_sales_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_sales_key text;
    v_detail_key text;
    v_payment_key text;
    v_old_key text;
    v_new_key text;
    v_has_details boolean;
    v_has_payments boolean;
    v_cust_status text;
    v_emp_status text;
BEGIN
    SELECT column_name INTO v_sales_key
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'SALES'
      AND column_name IN ('transNo', 'saleNo')
    ORDER BY CASE column_name WHEN 'transNo' THEN 0 ELSE 1 END
    LIMIT 1;
    v_detail_key := v_sales_key;
    v_payment_key := v_sales_key;

    v_old_key := to_jsonb(OLD) ->> v_sales_key;
    EXECUTE format(
        'SELECT EXISTS (SELECT 1 FROM public."SALESDETAIL" WHERE %I::text = $1)',
        v_detail_key
    ) INTO v_has_details USING v_old_key;
    EXECUTE format(
        'SELECT EXISTS (SELECT 1 FROM public."PAYMENT" WHERE %I::text = $1)',
        v_payment_key
    ) INTO v_has_payments USING v_old_key;

    IF TG_OP = 'DELETE' THEN
        IF v_has_details THEN
            RAISE EXCEPTION USING ERRCODE = '23503',
                MESSAGE = 'Cannot delete sale: detail lines exist; soft-delete by setting status = ''Inactive'' instead';
        END IF;
        IF v_has_payments THEN
            RAISE EXCEPTION USING ERRCODE = '23503',
                MESSAGE = 'Cannot delete sale: payment records exist; soft-delete by setting status = ''Inactive'' instead';
        END IF;
        RETURN OLD;
    END IF;

    v_new_key := to_jsonb(NEW) ->> v_sales_key;
    IF v_new_key IS DISTINCT FROM v_old_key AND (v_has_details OR v_has_payments) THEN
        RAISE EXCEPTION USING ERRCODE = '23503',
            MESSAGE = 'Cannot modify sale key: sale has dependent detail lines or payments';
    END IF;

    IF OLD."status" = 'Active' AND NEW."status" = 'Inactive' THEN
        EXECUTE format(
            'SELECT EXISTS (SELECT 1 FROM public."PAYMENT" WHERE %I::text = $1 AND "status" = ''Active'')',
            v_payment_key
        ) INTO v_has_payments USING v_old_key;
        IF v_has_payments THEN
            RAISE EXCEPTION USING ERRCODE = '23514',
                MESSAGE = 'Cannot deactivate sale with active payments; void/deactivate payments first';
        END IF;
    END IF;

    IF OLD."status" IS DISTINCT FROM NEW."status"
       AND (NEW."stamp" IS NULL OR TRIM(NEW."stamp") = '' OR NEW."stamp" = OLD."stamp") THEN
        RAISE EXCEPTION USING ERRCODE = '23514',
            MESSAGE = 'Audit stamp must be updated when changing sale status';
    END IF;

    IF OLD."status" = 'Inactive' AND NEW."status" = 'Active' THEN
        SELECT "status" INTO v_cust_status
        FROM public."CUSTOMER" WHERE "custNo" = NEW."custNo";
        IF v_cust_status IS DISTINCT FROM 'Active' THEN
            RAISE EXCEPTION USING ERRCODE = '23514',
                MESSAGE = 'Cannot restore sale: referenced customer is inactive or missing';
        END IF;

        IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'SALES' AND column_name = 'empNo'
        ) THEN
            EXECUTE 'SELECT "status" FROM public."EMPLOYEE" WHERE "empNo"::text = $1'
                INTO v_emp_status USING to_jsonb(NEW) ->> 'empNo';
            IF v_emp_status IS DISTINCT FROM 'Active' THEN
                RAISE EXCEPTION USING ERRCODE = '23514',
                    MESSAGE = 'Cannot restore sale: referenced employee is inactive or missing';
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sales_guard_lifecycle ON public."SALES";
CREATE TRIGGER trg_sales_guard_lifecycle
BEFORE UPDATE OR DELETE ON public."SALES"
FOR EACH ROW
EXECUTE FUNCTION public.fn_guard_sales_lifecycle();

CREATE OR REPLACE FUNCTION public.fn_guard_salesdetail_active_sale()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_sales_key text;
    v_sale_status text;
    v_sale_key text;
BEGIN
    IF NEW."status" = 'Active' THEN
        SELECT column_name INTO v_sales_key
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'SALES'
          AND column_name IN ('transNo', 'saleNo')
        ORDER BY CASE column_name WHEN 'transNo' THEN 0 ELSE 1 END
        LIMIT 1;

        v_sale_key := to_jsonb(NEW) ->> v_sales_key;
        EXECUTE format(
            'SELECT "status" FROM public."SALES" WHERE %I::text = $1',
            v_sales_key
        ) INTO v_sale_status USING v_sale_key;

        IF v_sale_status IS DISTINCT FROM 'Active' THEN
            RAISE EXCEPTION USING ERRCODE = '23514',
                MESSAGE = 'Cannot add or activate detail line on an inactive or non-existent sale';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_salesdetail_guard_active_sale ON public."SALESDETAIL";
CREATE TRIGGER trg_salesdetail_guard_active_sale
BEFORE INSERT OR UPDATE ON public."SALESDETAIL"
FOR EACH ROW
EXECUTE FUNCTION public.fn_guard_salesdetail_active_sale();

REVOKE DELETE ON public."SALES" FROM authenticated;
REVOKE DELETE ON public."SALESDETAIL" FROM authenticated;

COMMIT;
