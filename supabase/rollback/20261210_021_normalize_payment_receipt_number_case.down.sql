-- Restore the legacy PAYMENT receipt-number column name.
BEGIN;

DO $rollback$
DECLARE
    has_expected_column boolean;
    has_legacy_column boolean;
BEGIN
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
        RAISE EXCEPTION 'PAYMENT has both "ORNo" and "orNo"; refusing rollback to avoid ambiguity';
    ELSIF has_expected_column THEN
        ALTER TABLE public."PAYMENT" RENAME COLUMN "ORNo" TO "orNo";
    ELSIF NOT has_legacy_column THEN
        RAISE EXCEPTION 'PAYMENT receipt-number column missing: cannot roll back normalization';
    END IF;
END
$rollback$;

NOTIFY pgrst, 'reload schema';
COMMIT;
