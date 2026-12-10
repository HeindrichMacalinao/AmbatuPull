-- [S4-DBA-06] Final Database Production Review Verification Script
-- Read-only & non-destructive validation:
--   1. PRAGMA integrity_check = 'ok' and zero PRAGMA foreign_key_check violations
--   2. Core Hope, Inc. ERP tables (12) and reporting/security views (4) exist and execute cleanly
--   3. Zero orphaned records across all 9 foreign key relationships
--   4. View & trigger inventory check

PRAGMA foreign_keys = ON;

CREATE TEMP TABLE _s4_dba06_assert (
    ok INTEGER NOT NULL CHECK (ok = 1)
);

-- 1. Integrity and foreign-key checks
INSERT INTO _s4_dba06_assert (ok)
SELECT CASE
    WHEN (SELECT integrity_check FROM pragma_integrity_check) = 'ok'
     AND (SELECT COUNT(*) FROM pragma_foreign_key_check) = 0
    THEN 1 ELSE 0
END;

-- 2. Core tables and reporting/security views
INSERT INTO _s4_dba06_assert (ok)
SELECT CASE
    WHEN (SELECT COUNT(*) FROM sqlite_master
          WHERE type = 'table'
            AND name IN (
                'CUSTOMER', 'EMPLOYEE', 'DEPARTMENT', 'JOB', 'JOBHISTORY',
                'PRODUCT', 'PRICEHIST', 'SALES', 'SALESDETAIL', 'PAYMENT',
                'audit_log', 'app_user'
            )) = 12
     AND (SELECT COUNT(*) FROM sqlite_master
          WHERE type = 'view'
            AND name IN (
                'v_saleline',
                'v_sales_summary',
                'v_sales_balance',
                'v_audit_log_viewer'
            )) = 4
    THEN 1 ELSE 0
END;

-- Execute every core view so a broken definition fails this verification.
INSERT INTO _s4_dba06_assert (ok)
SELECT CASE
    WHEN (SELECT COUNT(*) FROM v_saleline) >= 0
     AND (SELECT COUNT(*) FROM v_sales_summary) >= 0
     AND (SELECT COUNT(*) FROM v_sales_balance) >= 0
     AND (SELECT COUNT(*) FROM v_audit_log_viewer) >= 0
    THEN 1 ELSE 0
END;

-- 3. Non-destructive orphan audit across all parent-child relationships
INSERT INTO _s4_dba06_assert (ok)
SELECT CASE
    WHEN (SELECT COUNT(*) FROM JOBHISTORY jh LEFT JOIN EMPLOYEE e ON jh.empNo = e.empNo WHERE e.empNo IS NULL) = 0
     AND (SELECT COUNT(*) FROM JOBHISTORY jh LEFT JOIN JOB j ON jh.jobCode = j.jobCode WHERE j.jobCode IS NULL) = 0
     AND (SELECT COUNT(*) FROM JOBHISTORY jh LEFT JOIN DEPARTMENT d ON jh.deptCode = d.deptCode WHERE d.deptCode IS NULL) = 0
     AND (SELECT COUNT(*) FROM PRICEHIST ph LEFT JOIN PRODUCT p ON ph.prodCode = p.prodCode WHERE p.prodCode IS NULL) = 0
     AND (SELECT COUNT(*) FROM SALES s LEFT JOIN CUSTOMER c ON s.custNo = c.custNo WHERE c.custNo IS NULL) = 0
     AND (SELECT COUNT(*) FROM SALES s LEFT JOIN EMPLOYEE e ON s.empNo = e.empNo WHERE e.empNo IS NULL) = 0
     AND (SELECT COUNT(*) FROM SALESDETAIL sd LEFT JOIN SALES s ON sd.transNo = s.transNo WHERE s.transNo IS NULL) = 0
     AND (SELECT COUNT(*) FROM SALESDETAIL sd LEFT JOIN PRODUCT p ON sd.prodCode = p.prodCode WHERE p.prodCode IS NULL) = 0
     AND (SELECT COUNT(*) FROM PAYMENT p LEFT JOIN SALES s ON p.transNo = s.transNo WHERE s.transNo IS NULL) = 0
    THEN 1 ELSE 0
END;

-- 4. Custom index and trigger inventory
INSERT INTO _s4_dba06_assert (ok)
SELECT CASE
    WHEN (SELECT COUNT(*) FROM sqlite_master
          WHERE type = 'index' AND name NOT LIKE 'sqlite_autoindex_%') > 0
     AND (SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger') > 0
    THEN 1 ELSE 0
END;

DROP TABLE _s4_dba06_assert;
