-- Use the lowercase payment/salesdetail tables guarded by the deployed
-- lowercase sales lifecycle trigger. Migrate any rows written to the legacy
-- quoted PAYMENT table first, then soft-delete/restore sale children atomically.
BEGIN;

DO $preflight$
DECLARE
    missing_columns text;
    conflicting_receipts bigint;
    orphaned_receipts bigint;
BEGIN
    SELECT string_agg(required.table_name || '.' || required.column_name, ', ' ORDER BY required.table_name, required.column_name)
    INTO missing_columns
    FROM (VALUES
        ('sales', 'transno'), ('sales', 'is_deleted'), ('sales', 'stamp'),
        ('salesdetail', 'transno'), ('salesdetail', 'is_deleted'), ('salesdetail', 'stamp'),
        ('payment', 'orno'), ('payment', 'paydate'), ('payment', 'amount'),
        ('payment', 'transno'), ('payment', 'is_deleted'), ('payment', 'stamp')
    ) AS required(table_name, column_name)
    WHERE NOT EXISTS (
        SELECT 1
        FROM information_schema.columns column_info
        WHERE column_info.table_schema = 'public'
          AND column_info.table_name = required.table_name
          AND column_info.column_name = required.column_name
    );

    IF missing_columns IS NOT NULL THEN
        RAISE EXCEPTION 'Payment lifecycle migration blocked; lowercase schema is missing: %', missing_columns;
    END IF;

    ALTER TABLE public.sales ALTER COLUMN stamp TYPE varchar(100);
    ALTER TABLE public.salesdetail ALTER COLUMN stamp TYPE varchar(100);
    ALTER TABLE public.payment ALTER COLUMN stamp TYPE varchar(100);

    IF to_regclass('public."PAYMENT"') IS NOT NULL THEN
        SELECT count(*) INTO orphaned_receipts
        FROM public."PAYMENT" legacy_payment
        LEFT JOIN public.sales sale ON sale.transno = legacy_payment."transNo"
        WHERE sale.transno IS NULL;
        IF orphaned_receipts > 0 THEN
            RAISE EXCEPTION 'Payment lifecycle migration blocked; % legacy PAYMENT receipt(s) reference missing lowercase sales rows', orphaned_receipts;
        END IF;

        SELECT count(*) INTO conflicting_receipts
        FROM public."PAYMENT" legacy_payment
        JOIN public.payment canonical_payment ON canonical_payment.orno = legacy_payment."ORNo"
        WHERE canonical_payment.paydate IS DISTINCT FROM legacy_payment."payDate"
           OR canonical_payment.amount IS DISTINCT FROM legacy_payment.amount
           OR canonical_payment.transno IS DISTINCT FROM legacy_payment."transNo"
           OR canonical_payment.is_deleted IS DISTINCT FROM (legacy_payment."status" <> 'Active');
        IF conflicting_receipts > 0 THEN
            RAISE EXCEPTION 'Payment lifecycle migration blocked; % receipt number(s) have conflicting legacy/canonical data', conflicting_receipts;
        END IF;

        INSERT INTO public.payment (orno, paydate, amount, transno, is_deleted, stamp)
        SELECT legacy_payment."ORNo",
               legacy_payment."payDate",
               legacy_payment.amount,
               legacy_payment."transNo",
               legacy_payment."status" <> 'Active',
               COALESCE(legacy_payment.stamp, 'MIGRATED system')
        FROM public."PAYMENT" legacy_payment
        ON CONFLICT (orno) DO NOTHING;
    END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.soft_delete_sale(p_transno text, p_stamp text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    updated_sale jsonb;
BEGIN
    UPDATE public.salesdetail
    SET is_deleted = true, stamp = p_stamp
    WHERE transno = p_transno AND is_deleted = false;

    UPDATE public.payment
    SET is_deleted = true, stamp = p_stamp
    WHERE transno = p_transno AND is_deleted = false;

    IF to_regclass('public."PAYMENT"') IS NOT NULL THEN
        EXECUTE 'UPDATE public."PAYMENT" SET "status" = ''Inactive'', "stamp" = $2 WHERE "transNo" = $1 AND "status" = ''Active'''
        USING p_transno, p_stamp;
    END IF;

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

    UPDATE public.salesdetail
    SET is_deleted = false, stamp = p_stamp
    WHERE transno = p_transno AND is_deleted = true AND stamp = previous_stamp;

    UPDATE public.payment
    SET is_deleted = false, stamp = p_stamp
    WHERE transno = p_transno AND is_deleted = true AND stamp = previous_stamp;

    IF to_regclass('public."PAYMENT"') IS NOT NULL THEN
        EXECUTE 'UPDATE public."PAYMENT" SET "status" = ''Active'', "stamp" = $2 WHERE "transNo" = $1 AND "status" = ''Inactive'' AND "stamp" = $3'
        USING p_transno, p_stamp, previous_stamp;
    END IF;

    RETURN updated_sale;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
