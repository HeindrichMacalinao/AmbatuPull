-- [S4-DBA-02] Payment Ledger Table (PAYMENT) & Customer Balance View (PostgreSQL / Supabase)
BEGIN;

CREATE TABLE IF NOT EXISTS public."PAYMENT" (
    "ORNo" varchar(10) PRIMARY KEY,
    "payDate" date NOT NULL,
    "amount" numeric(12,2) NOT NULL CHECK ("amount" > 0),
    "transNo" varchar(10) NOT NULL REFERENCES public."SALES"("transNo") ON DELETE RESTRICT,
    "status" varchar(8) NOT NULL DEFAULT 'Active' CHECK ("status" IN ('Active', 'Inactive')),
    "stamp" varchar(80) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_payment_transno_status
    ON public."PAYMENT" ("transNo", "status");

-- Trigger function: validates amount > 0, active parent sale, row-level lock on SALES for concurrency,
-- and rejects overpayments on INSERT / UPDATE / reactivation.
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

    -- Lock parent SALES row to serialize concurrent payments for the same transaction
    SELECT "status" INTO v_sale_status
    FROM public."SALES"
    WHERE "transNo" = NEW."transNo"
    FOR UPDATE;

    IF v_sale_status IS DISTINCT FROM 'Active' THEN
        RAISE EXCEPTION 'Cannot record or activate payment against an inactive or missing sale';
    END IF;

    IF NEW."status" = 'Active' THEN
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

DROP TRIGGER IF EXISTS trg_payment_validate_write ON public."PAYMENT";
CREATE TRIGGER trg_payment_validate_write
BEFORE INSERT OR UPDATE ON public."PAYMENT"
FOR EACH ROW
EXECUTE FUNCTION public.fn_validate_payment_write();

-- Prevent physical hard deletes on PAYMENT
CREATE OR REPLACE FUNCTION public.fn_prevent_payment_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'Hard delete prohibited on PAYMENT; set status = ''Inactive'' instead';
END;
$$;

DROP TRIGGER IF EXISTS trg_payment_prevent_delete ON public."PAYMENT";
CREATE TRIGGER trg_payment_prevent_delete
BEFORE DELETE ON public."PAYMENT"
FOR EACH ROW
EXECUTE FUNCTION public.fn_prevent_payment_delete();

-- Payment and customer balance data are server-only until authenticated
-- access can be limited by an approved row-level authorization policy.
ALTER TABLE public."PAYMENT" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."PAYMENT" FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public."PAYMENT" TO service_role;

DROP VIEW IF EXISTS public.v_sales_balance;
CREATE VIEW public.v_sales_balance
WITH (security_invoker = true) AS
SELECT
    vs."transNo",
    vs."salesDate",
    vs."custNo",
    c."custName",
    vs."totalLines",
    vs."missingPriceCount",
    vs."hasMissingPrice",
    vs."transactionTotal",
    ROUND(COALESCE(p."totalPaid", 0)::numeric, 2) AS "totalPaid",
    CASE
        WHEN vs."hasMissingPrice" THEN NULL
        ELSE ROUND((vs."transactionTotal" - COALESCE(p."totalPaid", 0))::numeric, 2)
    END AS "balance",
    ROUND(
        SUM(
            CASE
                WHEN vs."hasMissingPrice" THEN 0
                ELSE (vs."transactionTotal" - COALESCE(p."totalPaid", 0))
            END
        ) OVER (PARTITION BY vs."custNo")::numeric,
        2
    ) AS "customerTotalBalance",
    vs."status",
    vs."stamp"
FROM public.v_sales_summary vs
LEFT JOIN public."CUSTOMER" c
    ON vs."custNo" = c."custNo"
LEFT JOIN (
    SELECT
        "transNo",
        ROUND(SUM("amount")::numeric, 2) AS "totalPaid"
    FROM public."PAYMENT"
    WHERE "status" = 'Active'
    GROUP BY "transNo"
) p
    ON vs."transNo" = p."transNo";

REVOKE ALL ON public.v_sales_balance FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.v_sales_balance TO service_role;

COMMIT;
