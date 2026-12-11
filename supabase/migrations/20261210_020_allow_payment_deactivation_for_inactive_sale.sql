-- Allow payment soft-deactivation even when its parent sale is already inactive.
-- Creating or reactivating a payment still requires an active sale and a valid
-- balance, while deactivation must remain possible for lifecycle cleanup.
BEGIN;

CREATE OR REPLACE FUNCTION public.fn_validate_payment_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_sale_status varchar(8);
    v_total numeric(12,2);
    v_missing_price boolean;
    v_paid numeric(12,2);
BEGIN
    IF NEW."amount" IS NULL OR ROUND(NEW."amount"::numeric, 2) <= 0 THEN
        RAISE EXCEPTION 'Payment amount must be greater than zero';
    END IF;

    IF NEW."status" NOT IN ('Active', 'Inactive') THEN
        RAISE EXCEPTION 'Invalid PAYMENT status';
    END IF;

    IF NEW."status" = 'Active' THEN
        SELECT "status" INTO v_sale_status
        FROM public."SALES"
        WHERE "transNo" = NEW."transNo"
        FOR UPDATE;

        IF v_sale_status IS DISTINCT FROM 'Active' THEN
            RAISE EXCEPTION 'Cannot record or activate payment against an inactive or missing sale';
        END IF;

        SELECT "transactionTotal", "hasMissingPrice"
        INTO v_total, v_missing_price
        FROM public.v_sales_summary
        WHERE "transNo" = NEW."transNo";

        IF v_missing_price IS TRUE THEN
            RAISE EXCEPTION 'Cannot apply active payment to a sale with missing line prices';
        END IF;

        SELECT COALESCE(SUM("amount"), 0)::numeric(12,2)
        INTO v_paid
        FROM public."PAYMENT"
        WHERE "transNo" = NEW."transNo"
          AND "status" = 'Active'
          AND (TG_OP = 'INSERT' OR "ORNo" <> OLD."ORNo");

        IF ROUND((v_paid + NEW."amount")::numeric, 2) > ROUND(COALESCE(v_total, 0)::numeric, 2) THEN
            RAISE EXCEPTION 'Overpayment rejected: active payments exceed transaction total';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

COMMIT;
