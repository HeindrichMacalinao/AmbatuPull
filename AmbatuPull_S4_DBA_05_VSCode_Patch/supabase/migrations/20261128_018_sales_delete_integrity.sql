-- [S4-DBA-05] Referential Integrity & Deletion Constraint Verification for Sales, Details, and Payments (PostgreSQL / Supabase)
BEGIN;

-- 1. Verify ON DELETE RESTRICT / ON UPDATE RESTRICT foreign keys on SALES, SALESDETAIL, PAYMENT
DO $$
BEGIN
    -- SALES -> CUSTOMER
    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'SALES_custNo_fkey' AND conrelid = 'public."SALES"'::regclass
    ) THEN
        ALTER TABLE public."SALES" DROP CONSTRAINT "SALES_custNo_fkey";
    END IF;
    ALTER TABLE public."SALES"
        ADD CONSTRAINT "SALES_custNo_fkey"
        FOREIGN KEY ("custNo") REFERENCES public."CUSTOMER"("custNo")
        ON DELETE RESTRICT ON UPDATE RESTRICT;

    -- SALES -> EMPLOYEE
    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'SALES_empNo_fkey' AND conrelid = 'public."SALES"'::regclass
    ) THEN
        ALTER TABLE public."SALES" DROP CONSTRAINT "SALES_empNo_fkey";
    END IF;
    ALTER TABLE public."SALES"
        ADD CONSTRAINT "SALES_empNo_fkey"
        FOREIGN KEY ("empNo") REFERENCES public."EMPLOYEE"("empNo")
        ON DELETE RESTRICT ON UPDATE RESTRICT;

    -- SALESDETAIL -> SALES
    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'SALESDETAIL_transNo_fkey' AND conrelid = 'public."SALESDETAIL"'::regclass
    ) THEN
        ALTER TABLE public."SALESDETAIL" DROP CONSTRAINT "SALESDETAIL_transNo_fkey";
    END IF;
    ALTER TABLE public."SALESDETAIL"
        ADD CONSTRAINT "SALESDETAIL_transNo_fkey"
        FOREIGN KEY ("transNo") REFERENCES public."SALES"("transNo")
        ON DELETE RESTRICT ON UPDATE RESTRICT;

    -- PAYMENT -> SALES
    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'PAYMENT_transNo_fkey' AND conrelid = 'public."PAYMENT"'::regclass
    ) THEN
        ALTER TABLE public."PAYMENT" DROP CONSTRAINT "PAYMENT_transNo_fkey";
    END IF;
    ALTER TABLE public."PAYMENT"
        ADD CONSTRAINT "PAYMENT_transNo_fkey"
        FOREIGN KEY ("transNo") REFERENCES public."SALES"("transNo")
        ON DELETE RESTRICT ON UPDATE RESTRICT;
END $$;

-- 2. Block CUSTOMER deactivation or PK mutation when referenced by SALES
CREATE OR REPLACE FUNCTION public.fn_protect_referenced_customer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF EXISTS (SELECT 1 FROM public."SALES" WHERE "custNo" = OLD."custNo") THEN
            RAISE EXCEPTION 'Cannot delete customer: customer is referenced by existing sales records';
        END IF;
        RETURN OLD;
    END IF;

    IF NEW."custNo" <> OLD."custNo" AND EXISTS (
        SELECT 1 FROM public."SALES" WHERE "custNo" = OLD."custNo"
    ) THEN
        RAISE EXCEPTION 'Cannot modify custNo: customer is referenced by existing sales records';
    END IF;

    IF OLD."status" = 'Active' AND NEW."status" = 'Inactive' AND EXISTS (
        SELECT 1 FROM public."SALES" WHERE "custNo" = OLD."custNo"
    ) THEN
        RAISE EXCEPTION 'Cannot deactivate customer: customer is referenced by existing sales records';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_customer_protect_referenced ON public."CUSTOMER";
CREATE TRIGGER trg_customer_protect_referenced
BEFORE UPDATE OR DELETE ON public."CUSTOMER"
FOR EACH ROW
EXECUTE FUNCTION public.fn_protect_referenced_customer();

-- 3. Block EMPLOYEE deactivation or PK mutation when referenced by SALES (complements S3-DBA-04)
CREATE OR REPLACE FUNCTION public.fn_protect_referenced_employee_sales()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF EXISTS (SELECT 1 FROM public."SALES" WHERE "empNo" = OLD."empNo") THEN
            RAISE EXCEPTION 'Cannot delete employee: employee is referenced by existing sales records';
        END IF;
        RETURN OLD;
    END IF;

    IF NEW."empNo" <> OLD."empNo" AND EXISTS (
        SELECT 1 FROM public."SALES" WHERE "empNo" = OLD."empNo"
    ) THEN
        RAISE EXCEPTION 'Cannot modify empNo: employee is referenced by existing sales records';
    END IF;

    IF OLD."status" = 'Active' AND NEW."status" = 'Inactive' AND EXISTS (
        SELECT 1 FROM public."SALES" WHERE "empNo" = OLD."empNo"
    ) THEN
        RAISE EXCEPTION 'Cannot deactivate employee: employee is referenced by existing sales records';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_employee_protect_sales_ref ON public."EMPLOYEE";
CREATE TRIGGER trg_employee_protect_sales_ref
BEFORE UPDATE OR DELETE ON public."EMPLOYEE"
FOR EACH ROW
EXECUTE FUNCTION public.fn_protect_referenced_employee_sales();

-- 4. Guard SALES hard delete & soft-delete / restore transitions (preserves child rows untouched)
CREATE OR REPLACE FUNCTION public.fn_guard_sales_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_cust_status varchar(8);
    v_emp_status  varchar(8);
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF EXISTS (SELECT 1 FROM public."SALESDETAIL" WHERE "transNo" = OLD."transNo") THEN
            RAISE EXCEPTION 'Cannot delete sale: detail lines exist; soft-delete by setting status = ''Inactive'' instead';
        END IF;
        IF EXISTS (SELECT 1 FROM public."PAYMENT" WHERE "transNo" = OLD."transNo") THEN
            RAISE EXCEPTION 'Cannot delete sale: payment records exist; soft-delete by setting status = ''Inactive'' instead';
        END IF;
        RETURN OLD;
    END IF;

    IF NEW."transNo" <> OLD."transNo" AND (
        EXISTS (SELECT 1 FROM public."SALESDETAIL" WHERE "transNo" = OLD."transNo")
        OR EXISTS (SELECT 1 FROM public."PAYMENT" WHERE "transNo" = OLD."transNo")
    ) THEN
        RAISE EXCEPTION 'Cannot modify transNo: sale has dependent detail lines or payments';
    END IF;

    IF OLD."status" = 'Active' AND NEW."status" = 'Inactive' THEN
        IF EXISTS (
            SELECT 1 FROM public."PAYMENT" WHERE "transNo" = OLD."transNo" AND "status" = 'Active'
        ) THEN
            RAISE EXCEPTION 'Cannot deactivate sale with active payments; void/deactivate payments first';
        END IF;
    END IF;

    IF OLD."status" <> NEW."status" THEN
        IF NEW."stamp" IS NULL OR TRIM(NEW."stamp") = '' OR NEW."stamp" = OLD."stamp" THEN
            RAISE EXCEPTION 'Audit stamp must be updated when changing sale status';
        END IF;
    END IF;

    IF OLD."status" = 'Inactive' AND NEW."status" = 'Active' THEN
        SELECT "status" INTO v_cust_status FROM public."CUSTOMER" WHERE "custNo" = NEW."custNo";
        IF v_cust_status IS DISTINCT FROM 'Active' THEN
            RAISE EXCEPTION 'Cannot restore sale: referenced customer is inactive or missing';
        END IF;

        SELECT "status" INTO v_emp_status FROM public."EMPLOYEE" WHERE "empNo" = NEW."empNo";
        IF v_emp_status IS DISTINCT FROM 'Active' THEN
            RAISE EXCEPTION 'Cannot restore sale: referenced employee is inactive or missing';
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

-- 5. Block adding or reactivating SALESDETAIL lines onto an Inactive SALES header
CREATE OR REPLACE FUNCTION public.fn_guard_salesdetail_active_sale()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_sale_status varchar(8);
BEGIN
    IF NEW."status" = 'Active' THEN
        SELECT "status" INTO v_sale_status FROM public."SALES" WHERE "transNo" = NEW."transNo";
        IF v_sale_status IS DISTINCT FROM 'Active' THEN
            RAISE EXCEPTION 'Cannot add or activate detail line on an inactive or non-existent sale';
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

-- Least privilege: revoke direct DELETE on SALES, SALESDETAIL, PAYMENT from authenticated users
REVOKE DELETE ON public."SALES" FROM authenticated;
REVOKE DELETE ON public."SALESDETAIL" FROM authenticated;
REVOKE DELETE ON public."PAYMENT" FROM authenticated;

COMMIT;
