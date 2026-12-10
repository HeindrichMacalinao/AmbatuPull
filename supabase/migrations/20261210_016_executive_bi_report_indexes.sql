-- [S4-DBA-03] Executive BI report indexes (PostgreSQL 15+ / Supabase).
-- FAIL FAST if the S4-DBA-01 transNo/salesDate model is not present.
-- Do not map saleNo/saleDate or SALESDETAIL.unitPrice here: the S4-DBA-01
-- views derive historical prices from PRICEHIST and expect transNo/salesDate.
BEGIN;
DO $s4_preflight$
DECLARE
    missing_columns text;
BEGIN
    SELECT string_agg(req.table_name || '.' || req.column_name, ', ' ORDER BY req.table_name, req.column_name)
      INTO missing_columns
    FROM (VALUES
        ('SALES','transNo'), ('SALES','salesDate'), ('SALES','custNo'), ('SALES','status'),
        ('SALESDETAIL','transNo'), ('SALESDETAIL','prodCode'), ('SALESDETAIL','quantity'), ('SALESDETAIL','status'),
        ('PRICEHIST','prodCode'), ('PRICEHIST','effDate'), ('PRICEHIST','unitPrice'), ('PRICEHIST','status'),
        ('EMPLOYEE','empNo'), ('EMPLOYEE','lastName'), ('EMPLOYEE','firstName'), ('EMPLOYEE','dateSeparated'), ('EMPLOYEE','status')
    ) AS req(table_name, column_name)
    WHERE NOT EXISTS (
        SELECT 1 FROM information_schema.columns c
        WHERE c.table_schema = 'public'
          AND c.table_name = req.table_name
          AND c.column_name = req.column_name
    );
    IF missing_columns IS NOT NULL THEN
        RAISE EXCEPTION 'S4-DBA-03 PostgreSQL migration blocked. Missing expected S4 schema columns: %. The supplied base snapshot uses SALES.saleNo/saleDate and SALESDETAIL.unitPrice; reconcile S4-DBA-01 schema before applying this migration.', missing_columns;
    END IF;
END
$s4_preflight$;

CREATE INDEX idx_s4_sales_active_date_customer
    ON public."SALES" ("salesDate", "custNo", "transNo")
    WHERE "status" = 'Active';

CREATE INDEX idx_s4_salesdetail_active_trans_product
    ON public."SALESDETAIL" ("transNo", "prodCode") INCLUDE ("quantity")
    WHERE "status" = 'Active';

CREATE INDEX idx_s4_pricehist_product_status_effdate
    ON public."PRICEHIST" ("prodCode", "status", "effDate" DESC) INCLUDE ("unitPrice");

CREATE INDEX idx_s4_employee_active_directory
    ON public."EMPLOYEE" ("lastName", "firstName", "empNo")
    WHERE "status" = 'Active' AND "dateSeparated" IS NULL;

COMMIT;
