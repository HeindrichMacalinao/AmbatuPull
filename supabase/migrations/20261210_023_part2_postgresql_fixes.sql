BEGIN;

-- The deployed lowercase schema predates the current UI value lengths.
-- Preserve its active-row views while widening only the affected fields.
DO $migration$
DECLARE
    had_customer_active boolean := false;
    had_product_active boolean := false;
    column_length integer;
    constraint_name text;
BEGIN
    IF to_regclass('public.customer') IS NOT NULL THEN
        SELECT c.relkind = 'v'
        INTO had_customer_active
        FROM pg_class c
        WHERE c.oid = to_regclass('public.customer_active');
        had_customer_active := COALESCE(had_customer_active, false);
        IF had_customer_active THEN
            DROP VIEW public.customer_active;
        END IF;

        SELECT character_maximum_length INTO column_length
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'customer' AND column_name = 'payterm';
        FOR constraint_name IN
            SELECT conname
            FROM pg_constraint
            WHERE conrelid = 'public.customer'::regclass
              AND contype = 'c'
              AND pg_get_constraintdef(oid) ILIKE '%payterm%'
        LOOP
            EXECUTE format('ALTER TABLE public.customer DROP CONSTRAINT %I', constraint_name);
        END LOOP;
        IF column_length IS NOT NULL AND column_length < 20 THEN
            ALTER TABLE public.customer ALTER COLUMN payterm TYPE varchar(20);
        END IF;

        IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.customer'::regclass AND tgname = 'customer_bu_check' AND NOT tgisinternal) THEN
            DROP TRIGGER customer_bu_check ON public.customer;
        END IF;
        IF had_customer_active THEN
            CREATE VIEW public.customer_active AS
            SELECT * FROM public.customer WHERE NOT is_deleted;
        END IF;
    END IF;

    IF to_regclass('public.product') IS NOT NULL THEN
        SELECT c.relkind = 'v'
        INTO had_product_active
        FROM pg_class c
        WHERE c.oid = to_regclass('public.product_active');
        had_product_active := COALESCE(had_product_active, false);
        IF had_product_active THEN
            DROP VIEW public.product_active;
        END IF;

        SELECT character_maximum_length INTO column_length
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'product' AND column_name = 'unit';
        IF column_length IS NOT NULL AND column_length < 20 THEN
            ALTER TABLE public.product ALTER COLUMN unit TYPE varchar(20);
        END IF;

        FOR constraint_name IN
            SELECT conname
            FROM pg_constraint
            WHERE conrelid = 'public.product'::regclass
              AND contype = 'c'
              AND pg_get_constraintdef(oid) ILIKE '%unit%'
        LOOP
            EXECUTE format('ALTER TABLE public.product DROP CONSTRAINT %I', constraint_name);
        END LOOP;
        IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.product'::regclass AND tgname = 'product_bu_check' AND NOT tgisinternal) THEN
            DROP TRIGGER product_bu_check ON public.product;
        END IF;
        IF had_product_active THEN
            CREATE VIEW public.product_active AS
            SELECT * FROM public.product WHERE NOT is_deleted;
        END IF;
    END IF;
END
$migration$;

-- This view was introduced in migration 017. Some deployed databases skipped
-- that migration while the audit endpoint already expects the viewer contract.
DO $audit_view$
BEGIN
    IF to_regclass('public.v_audit_log_viewer') IS NULL THEN
        IF to_regclass('public.audit_log') IS NULL THEN
            RAISE EXCEPTION 'Cannot create v_audit_log_viewer: public.audit_log is missing';
        END IF;
        EXECUTE $view$
            CREATE VIEW public.v_audit_log_viewer
            WITH (security_invoker = true) AS
            SELECT
                al.id AS audit_id,
                al."timestamp" AS created_at,
                al.actor AS performed_by,
                al.entity AS module_table,
                al."entityId"::text AS record_pk,
                al.action AS raw_action,
                CASE UPPER(TRIM(COALESCE(al.action, '')))
                    WHEN 'INSERT' THEN 'CREATED'
                    WHEN 'CREATED' THEN 'CREATED'
                    WHEN 'UPDATE' THEN 'EDITED'
                    WHEN 'EDITED' THEN 'EDITED'
                    WHEN 'RIGHTS_UPDATED' THEN 'EDITED'
                    WHEN 'BLOCKED' THEN 'EDITED'
                    WHEN 'UNBLOCKED' THEN 'EDITED'
                    WHEN 'DELETE' THEN 'DELETED'
                    WHEN 'DELETED' THEN 'DELETED'
                    WHEN 'RESTORE' THEN 'RESTORED'
                    WHEN 'RESTORED' THEN 'RESTORED'
                    ELSE 'UNKNOWN'
                END AS action_category,
                al.details -> 'before' AS old_values,
                al.details -> 'after' AS new_values
            FROM public.audit_log al
        $view$;
    END IF;
END
$audit_view$;

REVOKE ALL ON public.v_audit_log_viewer FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.audit_log TO service_role;
GRANT SELECT ON public.v_audit_log_viewer TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
