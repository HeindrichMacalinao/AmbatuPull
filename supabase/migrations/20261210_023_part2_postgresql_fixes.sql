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
DECLARE
    id_column text;
    timestamp_column text;
    actor_column text;
    entity_column text;
    record_column text;
    action_column text;
    details_column text;
    old_values_column text;
    new_values_column text;
    old_values_expression text;
    new_values_expression text;
    missing_columns text;
BEGIN
    IF to_regclass('public.v_audit_log_viewer') IS NULL THEN
        IF to_regclass('public.audit_log') IS NULL THEN
            RAISE EXCEPTION 'Cannot create v_audit_log_viewer: public.audit_log is missing';
        END IF;

        SELECT column_name INTO id_column
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'audit_log'
          AND column_name IN ('id', 'audit_id')
        ORDER BY CASE column_name WHEN 'id' THEN 1 ELSE 2 END
        LIMIT 1;
        SELECT column_name INTO timestamp_column
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'audit_log'
          AND column_name IN ('timestamp', 'action_at', 'created_at')
        ORDER BY CASE column_name WHEN 'timestamp' THEN 1 WHEN 'action_at' THEN 2 ELSE 3 END
        LIMIT 1;
        SELECT column_name INTO actor_column
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'audit_log'
          AND column_name IN ('actor', 'performedBy', 'performed_by', 'action_by')
        ORDER BY CASE column_name WHEN 'actor' THEN 1 WHEN 'performedBy' THEN 2 WHEN 'performed_by' THEN 3 ELSE 4 END
        LIMIT 1;
        SELECT column_name INTO entity_column
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'audit_log'
          AND column_name IN ('entity', 'tableName', 'table_name', 'module_table')
        ORDER BY CASE column_name WHEN 'entity' THEN 1 WHEN 'tableName' THEN 2 WHEN 'table_name' THEN 3 ELSE 4 END
        LIMIT 1;
        SELECT column_name INTO record_column
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'audit_log'
          AND column_name IN ('entityId', 'recordId', 'record_id', 'record_key')
        ORDER BY CASE column_name WHEN 'entityId' THEN 1 WHEN 'recordId' THEN 2 WHEN 'record_id' THEN 3 ELSE 4 END
        LIMIT 1;
        SELECT column_name INTO action_column
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'audit_log'
          AND column_name = 'action';
        SELECT column_name INTO details_column
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'audit_log'
          AND column_name = 'details';
        SELECT column_name INTO old_values_column
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'audit_log'
          AND column_name IN ('old_values', 'oldValues')
        ORDER BY CASE column_name WHEN 'old_values' THEN 1 ELSE 2 END
        LIMIT 1;
        SELECT column_name INTO new_values_column
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'audit_log'
          AND column_name IN ('new_values', 'newValues')
        ORDER BY CASE column_name WHEN 'new_values' THEN 1 ELSE 2 END
        LIMIT 1;

        SELECT string_agg(required.name, ', ')
        INTO missing_columns
        FROM (VALUES
            ('audit id', id_column),
            ('timestamp', timestamp_column),
            ('actor', actor_column),
            ('entity/table name', entity_column),
            ('record key', record_column),
            ('action', action_column)
        ) AS required(name, value)
        WHERE required.value IS NULL;
        IF missing_columns IS NOT NULL THEN
            RAISE EXCEPTION 'Cannot create v_audit_log_viewer: public.audit_log is missing a recognized % column. Available columns: %',
                missing_columns,
                (SELECT string_agg(column_name, ', ' ORDER BY ordinal_position)
                 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'audit_log');
        END IF;

        IF details_column IS NOT NULL THEN
            old_values_expression := format('to_jsonb(al.%I) -> ''before''', details_column);
            new_values_expression := format('to_jsonb(al.%I) -> ''after''', details_column);
        ELSE
            old_values_expression := CASE WHEN old_values_column IS NULL
                THEN 'NULL::jsonb' ELSE format('to_jsonb(al.%I)', old_values_column) END;
            new_values_expression := CASE WHEN new_values_column IS NULL
                THEN 'NULL::jsonb' ELSE format('to_jsonb(al.%I)', new_values_column) END;
        END IF;

        EXECUTE format($view$
            CREATE VIEW public.v_audit_log_viewer
            WITH (security_invoker = true) AS
            SELECT
                al.%1$I AS audit_id,
                al.%2$I::timestamptz AS created_at,
                al.%3$I::text AS performed_by,
                al.%4$I::text AS module_table,
                al.%5$I::text AS record_pk,
                al.%6$I::text AS raw_action,
                CASE UPPER(TRIM(COALESCE(al.%6$I::text, '')))
                    WHEN 'INSERT' THEN 'CREATED'
                    WHEN 'CREATED' THEN 'CREATED'
                    WHEN 'ADD' THEN 'CREATED'
                    WHEN 'UPDATE' THEN 'EDITED'
                    WHEN 'EDITED' THEN 'EDITED'
                    WHEN 'EDIT' THEN 'EDITED'
                    WHEN 'RIGHTS_UPDATED' THEN 'EDITED'
                    WHEN 'BLOCKED' THEN 'EDITED'
                    WHEN 'UNBLOCKED' THEN 'EDITED'
                    WHEN 'DELETE' THEN 'DELETED'
                    WHEN 'DELETED' THEN 'DELETED'
                    WHEN 'RESTORE' THEN 'RESTORED'
                    WHEN 'RESTORED' THEN 'RESTORED'
                    ELSE 'UNKNOWN'
                END AS action_category,
                %7$s AS old_values,
                %8$s AS new_values
            FROM public.audit_log al
        $view$, id_column, timestamp_column, actor_column, entity_column,
            record_column, action_column, old_values_expression, new_values_expression);
    END IF;
END
$audit_view$;

REVOKE ALL ON public.v_audit_log_viewer FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.audit_log TO service_role;
GRANT SELECT ON public.v_audit_log_viewer TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
