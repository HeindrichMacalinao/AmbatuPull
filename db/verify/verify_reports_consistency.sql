-- S4-DBA-03 SQLite verification. Run only on a disposable/local database.
-- All fixture writes are enclosed in a transaction and removed by the final ROLLBACK.
-- Run with sqlite3 -bail so a failed CHECK assertion stops the script.
.bail on
PRAGMA foreign_keys = ON;
BEGIN IMMEDIATE;

CREATE TEMP TABLE _s4_dba03_assertions (
    check_name TEXT PRIMARY KEY,
    passed INTEGER NOT NULL CHECK (passed = 1)
);

-- Fixtures use isolated S4-DBA-03 keys. They are rolled back at the end.
INSERT INTO CUSTOMER(custNo,custName,status,stamp) VALUES
('C-RP01','Report Active Customer','Active','TEST S4-DBA-03'),
('C-RP02','Report Inactive Customer','Inactive','TEST S4-DBA-03');

INSERT INTO EMPLOYEE(empNo,lastName,firstName,hireDate,sepDate,status,stamp) VALUES
('E-RP01','Report','Alice','2020-01-01',NULL,'Active','TEST S4-DBA-03'),
('E-RP02','Report','Bob','2020-01-01',NULL,'Inactive','TEST S4-DBA-03'),
('E-RP03','Report','Carol','2020-01-01','2025-01-01','Active','TEST S4-DBA-03'),
('E-RP04','Report','Drew','2021-01-01',NULL,'Active','TEST S4-DBA-03');

INSERT INTO PRODUCT(prodCode,description,unit,status,stamp) VALUES
('P-RP01','Report Active Product','pcs','Active','TEST S4-DBA-03'),
('P-RP02','Report Inactive Product','pcs','Inactive','TEST S4-DBA-03');

INSERT INTO PRICEHIST(prodCode,effDate,unitPrice,status,stamp) VALUES
('P-RP01','2026-01-01',10.00,'Active','TEST S4-DBA-03'),
('P-RP01','2026-02-01',12.00,'Active','TEST S4-DBA-03'),
('P-RP01','2026-02-15',13.00,'Inactive','TEST S4-DBA-03'),
('P-RP01','2026-03-01',20.00,'Active','TEST S4-DBA-03'),
('P-RP01','2026-04-01',99.00,'Active','TEST S4-DBA-03'),
('P-RP02','2026-01-01',50.00,'Inactive','TEST S4-DBA-03');

INSERT INTO SALES(transNo,salesDate,custNo,empNo,status,stamp) VALUES
('RPT-001','2026-01-31','C-RP01','E-RP01','Active','TEST S4-DBA-03'),
('RPT-002','2026-02-01','C-RP01','E-RP01','Active','TEST S4-DBA-03'),
('RPT-003','2026-02-28','C-RP02','E-RP01','Active','TEST S4-DBA-03'),
('RPT-004','2026-03-01','C-RP02','E-RP01','Active','TEST S4-DBA-03'),
('RPT-005','2026-02-20','C-RP01','E-RP01','Active','TEST S4-DBA-03'),
('RPT-006','2026-02-21','C-RP01','E-RP01','Active','TEST S4-DBA-03'),
('RPT-007','2026-02-22','C-RP01','E-RP01','Active','TEST S4-DBA-03'),
('RPT-009','2026-03-01 23:59:59','C-RP01','E-RP01','Active','TEST S4-DBA-03');

INSERT INTO SALESDETAIL(transNo,prodCode,quantity,status,stamp) VALUES
('RPT-001','P-RP01',2,'Active','TEST S4-DBA-03'),
('RPT-002','P-RP01',3,'Active','TEST S4-DBA-03'),
('RPT-003','P-RP01',1,'Active','TEST S4-DBA-03'),
('RPT-003','P-RP02',2,'Active','TEST S4-DBA-03'),
('RPT-004','P-RP01',1,'Active','TEST S4-DBA-03'),
('RPT-005','P-RP01',2,'Active','TEST S4-DBA-03'),
('RPT-005','P-RP02',9,'Inactive','TEST S4-DBA-03'),
('RPT-006','P-RP01',4,'Inactive','TEST S4-DBA-03'),
('RPT-007','P-RP01',10,'Active','TEST S4-DBA-03');

UPDATE SALES
SET status = 'Inactive', stamp = 'TEST S4-DBA-03 inactive'
WHERE transNo = 'RPT-007';

INSERT OR IGNORE INTO JOB(jobCode,jobDesc,status,stamp) VALUES
('DEV_LEAD','Report Development Lead','Active','TEST S4-DBA-03'),
('MGR_SALES','Report Sales Manager','Active','TEST S4-DBA-03');

INSERT OR IGNORE INTO DEPARTMENT(deptCode,deptName,status,stamp) VALUES
('IT','Report Information Technology','Active','TEST S4-DBA-03'),
('SALES','Report Sales','Active','TEST S4-DBA-03');

INSERT INTO JOBHISTORY(empNo,jobCode,effDate,salary,deptCode,status,stamp) VALUES
('E-RP01','DEV_LEAD','2020-01-01',50000,'IT','Active','TEST S4-DBA-03'),
('E-RP01','MGR_SALES','2024-01-01',65000,'SALES','Active','TEST S4-DBA-03');

-- 1. Views and indexes are installed.
INSERT INTO _s4_dba03_assertions
SELECT 'required views exist', CASE WHEN
    (SELECT COUNT(*) FROM sqlite_master WHERE type='view' AND name IN ('v_saleline','v_sales_summary')) = 2
    THEN 1 ELSE 0 END;
INSERT INTO _s4_dba03_assertions
SELECT 'required indexes exist', CASE WHEN
    (SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN (
      'idx_s4_sales_active_date_customer', 'idx_s4_salesdetail_active_trans_product',
      'idx_s4_pricehist_product_status_effdate', 'idx_s4_employee_active_directory'
    )) = 4 THEN 1 ELSE 0 END;
INSERT INTO _s4_dba03_assertions
SELECT 'SALES has no stored total column', CASE WHEN NOT EXISTS (
    SELECT 1 FROM pragma_table_info('SALES') WHERE lower(name) LIKE '%total%'
) THEN 1 ELSE 0 END;

-- 2. Historical price selection: before, on, after price changes; inactive/future ignored.
INSERT INTO _s4_dba03_assertions
SELECT 'historical price values', CASE WHEN
    (SELECT unitPrice FROM v_saleline WHERE transNo='RPT-001' AND prodCode='P-RP01') = 10.00
    AND (SELECT unitPrice FROM v_saleline WHERE transNo='RPT-002' AND prodCode='P-RP01') = 12.00
    AND (SELECT unitPrice FROM v_saleline WHERE transNo='RPT-003' AND prodCode='P-RP01') = 12.00
    AND (SELECT unitPrice FROM v_saleline WHERE transNo='RPT-004' AND prodCode='P-RP01') = 20.00
    THEN 1 ELSE 0 END;

-- 3. The full-row customer/product/active-sales reconciliation (no Top N limit).
INSERT INTO _s4_dba03_assertions
SELECT 'customer/product/active-sales totals reconcile', CASE WHEN
    (SELECT ROUND(SUM(customer_total),2) FROM (
        SELECT custNo, ROUND(SUM(transactionTotal),2) AS customer_total
        FROM v_sales_summary
        WHERE transNo LIKE 'RPT-%'
          AND salesDate >= '2026-01-31' AND salesDate < date('2026-03-01','+1 day')
        GROUP BY custNo
    )) = 112.00
    AND (SELECT ROUND(COALESCE(SUM(l.lineTotal),0),2)
         FROM v_sales_summary vs JOIN v_saleline l
           ON l.transNo=vs.transNo AND l.status='Active'
         WHERE vs.transNo LIKE 'RPT-%'
           AND vs.salesDate >= '2026-01-31' AND vs.salesDate < date('2026-03-01','+1 day')) = 112.00
    AND (SELECT ROUND(SUM(sales_total),2) FROM (
        SELECT transNo, ROUND(SUM(transactionTotal),2) AS sales_total
        FROM v_sales_summary
        WHERE transNo LIKE 'RPT-%'
          AND salesDate >= '2026-01-31' AND salesDate < date('2026-03-01','+1 day')
        GROUP BY transNo
    )) = 112.00
    THEN 1 ELSE 0 END;

-- 4. Missing-price line is visible and flagged; its known priced line remains in the partial amount.
INSERT INTO _s4_dba03_assertions
SELECT 'missing-price sale is flagged with partial amount', CASE WHEN
    (SELECT missingPriceCount FROM v_sales_summary WHERE transNo='RPT-003') = 1
    AND (SELECT hasMissingPrice FROM v_sales_summary WHERE transNo='RPT-003') = 1
    AND (SELECT transactionTotal FROM v_sales_summary WHERE transNo='RPT-003') = 12.00
    THEN 1 ELSE 0 END;

-- 5. Inactive line and inactive sale are excluded; zero-active-line sale remains.
INSERT INTO _s4_dba03_assertions
SELECT 'inactive line excluded', CASE WHEN
    (SELECT totalLines FROM v_sales_summary WHERE transNo='RPT-005') = 1
    AND (SELECT transactionTotal FROM v_sales_summary WHERE transNo='RPT-005') = 24.00
    THEN 1 ELSE 0 END;
INSERT INTO _s4_dba03_assertions
SELECT 'zero-active-line sale retained', CASE WHEN
    (SELECT totalLines FROM v_sales_summary WHERE transNo='RPT-006') = 0
    AND (SELECT transactionTotal FROM v_sales_summary WHERE transNo='RPT-006') = 0.00
    THEN 1 ELSE 0 END;
INSERT INTO _s4_dba03_assertions
SELECT 'end-date timestamp is included', CASE WHEN EXISTS (
    SELECT 1 FROM v_sales_summary
    WHERE transNo='RPT-009' AND salesDate >= '2026-01-31'
      AND salesDate < date('2026-03-01','+1 day')
) THEN 1 ELSE 0 END;
INSERT INTO _s4_dba03_assertions
SELECT 'inactive sale excluded', CASE WHEN NOT EXISTS (
    SELECT 1 FROM v_sales_summary WHERE transNo='RPT-007'
) THEN 1 ELSE 0 END;

-- 6. Historical inactive customer/product rows remain available to historical reports.
INSERT INTO _s4_dba03_assertions
SELECT 'inactive customer remains joinable', CASE WHEN EXISTS (
    SELECT 1 FROM v_sales_summary vs JOIN CUSTOMER c ON c.custNo=vs.custNo
    WHERE vs.transNo='RPT-003' AND c.status='Inactive'
) THEN 1 ELSE 0 END;
INSERT INTO _s4_dba03_assertions
SELECT 'inactive product remains joinable', CASE WHEN EXISTS (
    SELECT 1 FROM v_saleline l JOIN PRODUCT p ON p.prodCode=l.prodCode
    WHERE l.transNo='RPT-003' AND l.prodCode='P-RP02' AND p.status='Inactive'
) THEN 1 ELSE 0 END;

-- 7. Active employee rule and employee without history.
INSERT INTO _s4_dba03_assertions
SELECT 'active employee filter excludes soft-deleted and separated', CASE WHEN
    (SELECT COUNT(*) FROM EMPLOYEE WHERE status='Active' AND sepDate IS NULL
      AND empNo IN ('E-RP01','E-RP02','E-RP03','E-RP04')) = 2
    THEN 1 ELSE 0 END;
INSERT INTO _s4_dba03_assertions
SELECT 'employee without job history is preserved', CASE WHEN EXISTS (
    SELECT 1 FROM EMPLOYEE e LEFT JOIN JOBHISTORY h ON h.empNo=e.empNo
    WHERE e.empNo='E-RP04' AND h.empNo IS NULL
) THEN 1 ELSE 0 END;

-- 8. Duplicate effective dates must not exist; schema primary key should enforce this.
INSERT INTO _s4_dba03_assertions
SELECT 'no duplicate PRICEHIST product/effective-date pairs', CASE WHEN NOT EXISTS (
    SELECT 1 FROM PRICEHIST GROUP BY prodCode,effDate HAVING COUNT(*) > 1
) THEN 1 ELSE 0 END;

SELECT check_name, 'PASS' AS result FROM _s4_dba03_assertions ORDER BY check_name;
SELECT 'expected reconciliation total' AS metric, 112.00 AS expected_amount,
       ROUND((SELECT SUM(transactionTotal) FROM v_sales_summary
              WHERE transNo LIKE 'RPT-%'
                AND salesDate >= '2026-01-31' AND salesDate < date('2026-03-01','+1 day')),2) AS actual_amount;

-- 9. Inspect plans without forcing an index. Small fixture tables may legitimately scan.
EXPLAIN QUERY PLAN
SELECT transNo FROM SALES
WHERE status='Active' AND salesDate >= '2026-01-31' AND salesDate < '2026-03-02'
ORDER BY salesDate, custNo, transNo;
EXPLAIN QUERY PLAN
SELECT prodCode, quantity FROM SALESDETAIL
WHERE transNo='RPT-005' AND status='Active';
EXPLAIN QUERY PLAN
SELECT unitPrice FROM PRICEHIST
WHERE prodCode='P-RP01' AND status='Active' AND effDate <= '2026-02-28'
ORDER BY effDate DESC LIMIT 1;
EXPLAIN QUERY PLAN
SELECT empNo FROM EMPLOYEE
WHERE status='Active' AND sepDate IS NULL
ORDER BY lastName, firstName, empNo;

ROLLBACK;
-- The temporary fixture rows and temp assertion table are gone after this point.
