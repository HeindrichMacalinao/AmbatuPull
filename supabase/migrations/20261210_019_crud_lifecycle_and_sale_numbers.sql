BEGIN;

CREATE SEQUENCE IF NOT EXISTS public.sales_transno_seq MINVALUE 1 START WITH 1;

DO $migration$
DECLARE
    table_name text;
    constraint_name text;
    max_number bigint;
BEGIN
    FOR table_name IN
        SELECT c.relname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind = 'r'
          AND c.relname IN ('product', 'PRODUCT')
    LOOP
        FOR constraint_name IN
            SELECT conname
            FROM pg_constraint
            WHERE conrelid = format('public.%I', table_name)::regclass
              AND conname IN ('unit_ck', 'chk_product_unit')
        LOOP
            EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', table_name, constraint_name);
        END LOOP;
    END LOOP;

    FOR table_name IN
        SELECT c.relname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind = 'r'
          AND c.relname IN ('customer', 'CUSTOMER')
    LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS trg_customer_protect_referenced ON public.%I', table_name);
        EXECUTE format('DROP TRIGGER IF EXISTS trg_customer_block_delete_referenced ON public.%I', table_name);
    END LOOP;

    IF to_regclass('public.sales') IS NOT NULL THEN
        EXECUTE $sql$
            SELECT COALESCE(MAX(substring(transno from '[0-9]+$')::bigint), 0)
            FROM public.sales
            WHERE transno ~ '^TR[0-9]+$'
        $sql$ INTO max_number;
        PERFORM setval('public.sales_transno_seq', greatest(max_number, 1), max_number > 0);
    END IF;
END
$migration$;

CREATE OR REPLACE FUNCTION public.next_sales_transno()
RETURNS text
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
    SELECT 'TR' || CASE
        WHEN next_number < 1000000 THEN lpad(next_number::text, 6, '0')
        ELSE next_number::text
    END
    FROM (SELECT nextval('public.sales_transno_seq') AS next_number) reserved
$$;

CREATE OR REPLACE FUNCTION public.soft_delete_sale(p_transno text, p_stamp text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    updated_sale jsonb;
BEGIN
    EXECUTE 'UPDATE public."PAYMENT" SET "status" = ''Inactive'', "stamp" = $2 WHERE "transNo" = $1 AND "status" = ''Active'''
        USING p_transno, p_stamp;

    EXECUTE 'UPDATE public.sales AS s SET is_deleted = true, stamp = $2 WHERE transno = $1 AND is_deleted = false RETURNING to_jsonb(s)'
        INTO updated_sale USING p_transno, p_stamp;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Sale transaction not found or already inactive';
    END IF;
    RETURN updated_sale;
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_sale(p_transno text, p_stamp text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    previous_stamp text;
    updated_sale jsonb;
BEGIN
    EXECUTE 'SELECT stamp FROM public.sales WHERE transno = $1 AND is_deleted = true FOR UPDATE'
        INTO previous_stamp USING p_transno;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Sale transaction not found or already active';
    END IF;

    EXECUTE 'UPDATE public.sales AS s SET is_deleted = false, stamp = $2 WHERE transno = $1 RETURNING to_jsonb(s)'
        INTO updated_sale USING p_transno, p_stamp;

    EXECUTE 'UPDATE public."PAYMENT" SET "status" = ''Active'', "stamp" = $2 WHERE "transNo" = $1 AND "status" = ''Inactive'' AND "stamp" = $3'
        USING p_transno, p_stamp, previous_stamp;

    RETURN updated_sale;
END;
$$;

REVOKE ALL ON FUNCTION public.next_sales_transno() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.soft_delete_sale(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.restore_sale(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.next_sales_transno() TO service_role;
GRANT EXECUTE ON FUNCTION public.soft_delete_sale(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.restore_sale(text, text) TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.sales_transno_seq TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
