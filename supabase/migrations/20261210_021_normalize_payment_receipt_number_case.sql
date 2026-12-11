-- Align the legacy PAYMENT receipt-number column with the application contract.
-- The original core schema created "orNo"; later queries and trigger functions
-- use the case-sensitive "ORNo". Rename in place so existing receipt data and
-- dependent constraints/indexes are preserved.
BEGIN;

DO $migration$
DECLARE
    has_expected_column boolean;
    has_legacy_column boolean;
BEGIN
    IF to_regclass('public."PAYMENT"') IS NULL THEN
        RAISE EXCEPTION 'PAYMENT migration prerequisite missing: public."PAYMENT" does not exist';
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'PAYMENT'
          AND column_name = 'ORNo'
    ) INTO has_expected_column;

    SELECT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'PAYMENT'
          AND column_name = 'orNo'
    ) INTO has_legacy_column;

    IF has_expected_column AND has_legacy_column THEN
        RAISE EXCEPTION 'PAYMENT has both "ORNo" and "orNo"; reconcile duplicate receipt-number columns before migration';
    ELSIF has_legacy_column THEN
        ALTER TABLE public."PAYMENT" RENAME COLUMN "orNo" TO "ORNo";
    ELSIF NOT has_expected_column THEN
        RAISE EXCEPTION 'PAYMENT receipt-number column missing: expected "ORNo" or legacy "orNo"';
    END IF;
END
$migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
