-- S4-DBA-03 PostgreSQL preflight + rollback-only verification.
-- Run with psql -v ON_ERROR_STOP=1 against a DISPOSABLE PostgreSQL database only.
-- The script checks the S4-DBA-01 schema/view contract before creating any fixture rows.
-- All fixture inserts are rolled back. It is intentionally fail-fast on the supplied
-- repository snapshot, whose base PostgreSQL schema currently uses saleNo/saleDate.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '30s';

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
        ('EMPLOYEE','empNo'), ('EMPLOYEE','lastName'), ('EMPLOYEE','firstName'), ('EMPLOYEE','dateHired'), ('EMPLOYEE','dateSeparated'), ('EMPLOYEE','status'),
        ('JOBHISTORY','empNo'), ('JOBHISTORY','effDate'), ('JOBHISTORY','jobCode'), ('JOBHISTORY','salary'), ('JOBHISTORY','status')
    ) AS req(table_name, column_name)
    WHERE NOT EXISTS (
        SELECT 1 FROM information_schema.columns c
        WHERE c.table_schema='public' AND c.table_name=req.table_name AND c.column_name=req.column_name
    );
    IF missing_columns IS NOT NULL THEN
        RAISE EXCEPTION 'S4-DBA-03 verification blocked; missing expected columns: %. Reconcile PostgreSQL core schema with S4-DBA-01 before running BI reports.', missing_columns;
    END IF;
    IF to_regclass('public.v_saleline') IS NULL OR to_regclass('public.v_sales_summary') IS NULL THEN
        RAISE EXCEPTION 'S4-DBA-01 v_saleline and v_sales_summary views are required';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_class c
        WHERE c.oid='public.v_saleline'::regclass AND c.reloptions @> ARRAY['security_invoker=true']
    ) OR NOT EXISTS (
        SELECT 1 FROM pg_class c
        WHERE c.oid='public.v_sales_summary'::regclass AND c.reloptions @> ARRAY['security_invoker=true']
    ) THEN
        RAISE EXCEPTION 'S4-DBA-03 requires security_invoker=true on both sales pricing views';
    END IF;
END
$s4_preflight$;

DO $s4_fixture_guard$
BEGIN
    IF EXISTS (SELECT 1 FROM public."CUSTOMER" WHERE "custNo" IN ('C-RP01','C-RP02'))
       OR EXISTS (SELECT 1 FROM public."PRODUCT" WHERE "prodCode" IN ('P-RP01','P-RP02'))
       OR EXISTS (SELECT 1 FROM public."SALES" WHERE "transNo" LIKE 'RPT-%')
       OR EXISTS (SELECT 1 FROM public."EMPLOYEE" WHERE "empNo" LIKE 'E-RP%')
       OR EXISTS (SELECT 1 FROM public."DEPARTMENT" WHERE "deptCode"='D-RP03')
       OR EXISTS (SELECT 1 FROM public."JOB" WHERE "jobCode"='J-RP03') THEN
        RAISE EXCEPTION 'S4-DBA-03 fixture key collision; use a fresh disposable database';
    END IF;
END
$s4_fixture_guard$;

INSERT INTO public."CUSTOMER" ("custNo","custName","status","stamp") VALUES
('C-RP01','Report Active Customer','Active','TEST S4-DBA-03'),
('C-RP02','Report Inactive Customer','Inactive','TEST S4-DBA-03');

INSERT INTO public."PRODUCT" ("prodCode","description","unit","status","stamp") VALUES
('P-RP01','Report Active Product','pcs','Active','TEST S4-DBA-03'),
('P-RP02','Report Inactive Product','pcs','Inactive','TEST S4-DBA-03');

INSERT INTO public."PRICEHIST" ("prodCode","effDate","unitPrice","status","stamp") VALUES
('P-RP01','2026-01-01',10.00,'Active','TEST S4-DBA-03'),
('P-RP01','2026-02-01',12.00,'Active','TEST S4-DBA-03'),
('P-RP01','2026-02-15',13.00,'Inactive','TEST S4-DBA-03'),
('P-RP01','2026-03-01',20.00,'Active','TEST S4-DBA-03'),
('P-RP01','2026-04-01',99.00,'Active','TEST S4-DBA-03'),
('P-RP02','2026-01-01',50.00,'Inactive','TEST S4-DBA-03');

INSERT INTO public."SALES" ("transNo","salesDate","custNo","status","stamp") VALUES
('RPT-001','2026-01-31','C-RP01','Active','TEST S4-DBA-03'),
('RPT-002','2026-02-01','C-RP01','Active','TEST S4-DBA-03'),
('RPT-003','2026-02-28','C-RP02','Active','TEST S4-DBA-03'),
('RPT-004','2026-03-01','C-RP02','Active','TEST S4-DBA-03'),
('RPT-005','2026-02-20','C-RP01','Active','TEST S4-DBA-03'),
('RPT-006','2026-02-21','C-RP01','Active','TEST S4-DBA-03'),
('RPT-007','2026-02-22','C-RP01','Inactive','TEST S4-DBA-03');

INSERT INTO public."SALESDETAIL" ("transNo","prodCode","quantity","status","stamp") VALUES
('RPT-001','P-RP01',2,'Active','TEST S4-DBA-03'),
('RPT-002','P-RP01',3,'Active','TEST S4-DBA-03'),
('RPT-003','P-RP01',1,'Active','TEST S4-DBA-03'),
('RPT-003','P-RP02',2,'Active','TEST S4-DBA-03'),
('RPT-004','P-RP01',1,'Active','TEST S4-DBA-03'),
('RPT-005','P-RP01',2,'Active','TEST S4-DBA-03'),
('RPT-005','P-RP02',9,'Inactive','TEST S4-DBA-03'),
('RPT-006','P-RP01',4,'Inactive','TEST S4-DBA-03'),
('RPT-007','P-RP01',10,'Active','TEST S4-DBA-03');

-- HR fixtures: PostgreSQL schema uses dateHired/dateSeparated and JOBHISTORY has no deptCode.
INSERT INTO public."DEPARTMENT" ("deptCode","deptName","status","stamp")
VALUES ('D-RP03','Report Test Department','Active','TEST S4-DBA-03');
INSERT INTO public."JOB" ("jobCode","jobDesc","status","stamp")
VALUES ('J-RP03','Report Test Job','Active','TEST S4-DBA-03');
INSERT INTO public."EMPLOYEE" ("empNo","lastName","firstName","deptCode","jobCode","dateHired","dateSeparated","status","stamp") VALUES
('E-RP01','Report','Alice','D-RP03','J-RP03','2020-01-01',NULL,'Active','TEST S4-DBA-03'),
('E-RP02','Report','Bob','D-RP03','J-RP03','2020-01-01',NULL,'Inactive','TEST S4-DBA-03'),
('E-RP03','Report','Carol','D-RP03','J-RP03','2020-01-01','2025-01-01','Active','TEST S4-DBA-03'),
('E-RP04','Report','Drew','D-RP03','J-RP03','2021-01-01',NULL,'Active','TEST S4-DBA-03');
INSERT INTO public."JOBHISTORY" ("empNo","effDate","jobCode","salary","status","stamp") VALUES
('E-RP01','2020-01-01','J-RP03',50000,'Active','TEST S4-DBA-03'),
('E-RP01','2024-01-01','J-RP03',65000,'Active','TEST S4-DBA-03');

-- Reconciliation is all-row, before Top N.
DO $s4_assert$
DECLARE
    v_customer numeric(14,2);
    v_product numeric(14,2);
    v_sales numeric(14,2);
    v_missing integer;
    v_empty_lines integer;
BEGIN
    SELECT ROUND(SUM("transactionTotal")::numeric,2) INTO v_customer
    FROM public.v_sales_summary
    WHERE "transNo" BETWEEN 'RPT-001' AND 'RPT-007'
      AND "salesDate" >= DATE '2026-01-31'
      AND "salesDate" < DATE '2026-03-02';

    SELECT ROUND(COALESCE(SUM(l."lineTotal"),0)::numeric,2) INTO v_product
    FROM public.v_sales_summary vs
    JOIN public.v_saleline l ON l."transNo"=vs."transNo" AND l."status"='Active'
    WHERE vs."transNo" BETWEEN 'RPT-001' AND 'RPT-007'
      AND vs."salesDate" >= DATE '2026-01-31'
      AND vs."salesDate" < DATE '2026-03-02';

    SELECT ROUND(SUM("transactionTotal")::numeric,2) INTO v_sales
    FROM public.v_sales_summary
    WHERE "transNo" BETWEEN 'RPT-001' AND 'RPT-007'
      AND "salesDate" >= DATE '2026-01-31'
      AND "salesDate" < DATE '2026-03-02';

    SELECT "missingPriceCount" INTO v_missing FROM public.v_sales_summary WHERE "transNo"='RPT-003';
    SELECT "totalLines" INTO v_empty_lines FROM public.v_sales_summary WHERE "transNo"='RPT-006';

    IF v_customer <> 112.00 OR v_product <> 112.00 OR v_sales <> 112.00 THEN
        RAISE EXCEPTION 'Report totals do not reconcile: customers %, products %, sales %', v_customer, v_product, v_sales;
    END IF;
    IF v_missing <> 1 THEN RAISE EXCEPTION 'Missing-price line was not flagged'; END IF;
    IF v_empty_lines <> 0 THEN RAISE EXCEPTION 'Zero-active-line sale was not retained'; END IF;
    IF (SELECT h."unitPrice" FROM public."PRICEHIST" h
        WHERE h."prodCode"='P-RP01' AND h."status"='Active' AND h."effDate" <= DATE '2026-02-28'
        ORDER BY h."effDate" DESC LIMIT 1) <> 12.00 THEN
        RAISE EXCEPTION 'Product Master List as-of price lookup failed';
    END IF;
    IF EXISTS (SELECT 1 FROM public."PRICEHIST" GROUP BY "prodCode","effDate" HAVING COUNT(*) > 1) THEN
        RAISE EXCEPTION 'Duplicate PRICEHIST product/effective-date pair detected';
    END IF;
    IF EXISTS (SELECT 1 FROM public.v_sales_summary WHERE "transNo"='RPT-007') THEN
        RAISE EXCEPTION 'Inactive sale was included';
    END IF;
    IF (SELECT "unitPrice" FROM public.v_saleline WHERE "transNo"='RPT-001' AND "prodCode"='P-RP01') <> 10.00
       OR (SELECT "unitPrice" FROM public.v_saleline WHERE "transNo"='RPT-002' AND "prodCode"='P-RP01') <> 12.00
       OR (SELECT "unitPrice" FROM public.v_saleline WHERE "transNo"='RPT-004' AND "prodCode"='P-RP01') <> 20.00 THEN
        RAISE EXCEPTION 'Historical price boundary selection failed';
    END IF;
    IF (SELECT COUNT(*) FROM public."EMPLOYEE" WHERE "empNo" LIKE 'E-RP%' AND "status"='Active' AND "dateSeparated" IS NULL) <> 2 THEN
        RAISE EXCEPTION 'Active employee filter failed';
    END IF;
    IF (SELECT COUNT(*) FROM public."EMPLOYEE" e LEFT JOIN public."JOBHISTORY" h ON h."empNo"=e."empNo"
        WHERE e."empNo"='E-RP04' AND h."empNo" IS NULL) <> 1 THEN
        RAISE EXCEPTION 'Employee without history was not preserved';
    END IF;
END
$s4_assert$;

SELECT 'All PostgreSQL S4-DBA-03 consistency assertions passed; fixture data will be rolled back.' AS result;
ROLLBACK;
