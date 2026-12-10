-- Restore the pre-022 RPC behavior. This rollback does not undo copied receipt
-- rows; the copy is idempotent and those rows may have received new references.
BEGIN;

CREATE OR REPLACE FUNCTION public.soft_delete_sale(p_transno text, p_stamp text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    updated_sale jsonb;
BEGIN
    UPDATE public."PAYMENT"
    SET "status" = 'Inactive', "stamp" = p_stamp
    WHERE "transNo" = p_transno AND "status" = 'Active';

    UPDATE public.sales AS sale
    SET is_deleted = true, stamp = p_stamp
    WHERE transno = p_transno AND is_deleted = false
    RETURNING to_jsonb(sale) INTO updated_sale;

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
    SELECT stamp INTO previous_stamp
    FROM public.sales
    WHERE transno = p_transno AND is_deleted = true
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Sale transaction not found or already active';
    END IF;

    UPDATE public.sales AS sale
    SET is_deleted = false, stamp = p_stamp
    WHERE transno = p_transno
    RETURNING to_jsonb(sale) INTO updated_sale;

    UPDATE public."PAYMENT"
    SET "status" = 'Active', "stamp" = p_stamp
    WHERE "transNo" = p_transno AND "status" = 'Inactive' AND "stamp" = previous_stamp;

    RETURN updated_sale;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
