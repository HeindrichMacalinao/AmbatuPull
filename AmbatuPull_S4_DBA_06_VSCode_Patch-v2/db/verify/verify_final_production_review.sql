-- [S4-DBA-06] Final Database Production Review Verification Script
-- Read-only & non-destructive validation:
--   1. PRAGMA integrity_check = 'ok' and zero PRAGMA foreign_key_check violations
--   2. Core Hope, Inc. ERP tables (12) and reporting/security views (4) exist and execute cleanly
--   3. Zero orphaned records across all 9 foreign key relationships
--   4. View & trigger inventory check

PRAGMA foreign_keys = ON;
PRAGMA integrity_check;
-- Expected: ok

PRAGMA foreign_key_check;
-- Expected: 0 rows

-- 1. Core tables check
SELECT COUNT(*) AS core_table_count
FROM sqlite_master
WHERE type = 'table'
  AND name IN (
      'CUSTOMER', 'EMPLOYEE', 'DEPARTMENT', 'JOB', 'JOBHISTORY',
      'PRODUCT', 'PRICEHIST', 'SALES', 'SALESDETAIL', 'PAYMENT',
      'audit_log', 'app_user'
  );
-- Expected: 12

-- 2. Reporting & security views check
SELECT COUNT(*) AS core_view_count
FROM sqlite_master
WHERE type = 'view'
  AND name IN (
      'v_saleline',
      'v_sales_summary',
      'v_sales_balance',
      'v_audit_log_viewer'
  );
-- Expected: 4

SELECT
    (SELECT COUNT(*) FROM v_saleline) AS saleline_rows,
    (SELECT COUNT(*) FROM v_sales_summary) AS summary_rows,
    (SELECT COUNT(*) FROM v_sales_balance) AS balance_rows,
    (SELECT COUNT(*) FROM v_audit_log_viewer) AS audit_viewer_rows;

-- 3. Non-destructive orphan audit across all parent-child relationships
SELECT
    (SELECT COUNT(*) FROM JOBHISTORY jh LEFT JOIN EMPLOYEE e ON jh.empNo = e.empNo WHERE e.empNo IS NULL) AS orphan_jh_emp,
    (SELECT COUNT(*) FROM JOBHISTORY jh LEFT JOIN JOB j ON jh.jobCode = j.jobCode WHERE j.jobCode IS NULL) AS orphan_jh_job,
    (SELECT COUNT(*) FROM JOBHISTORY jh LEFT JOIN DEPARTMENT d ON jh.deptCode = d.deptCode WHERE d.deptCode IS NULL) AS orphan_jh_dept,
    (SELECT COUNT(*) FROM PRICEHIST ph LEFT JOIN PRODUCT p ON ph.prodCode = p.prodCode WHERE p.prodCode IS NULL) AS orphan_ph_prod,
    (SELECT COUNT(*) FROM SALES s LEFT JOIN CUSTOMER c ON s.custNo = c.custNo WHERE c.custNo IS NULL) AS orphan_sales_cust,
    (SELECT COUNT(*) FROM SALES s LEFT JOIN EMPLOYEE e ON s.empNo = e.empNo WHERE e.empNo IS NULL) AS orphan_sales_emp,
    (SELECT COUNT(*) FROM SALESDETAIL sd LEFT JOIN SALES s ON sd.transNo = s.transNo WHERE s.transNo IS NULL) AS orphan_sd_sales,
    (SELECT COUNT(*) FROM SALESDETAIL sd LEFT JOIN PRODUCT p ON sd.prodCode = p.prodCode WHERE p.prodCode IS NULL) AS orphan_sd_prod,
    (SELECT COUNT(*) FROM PAYMENT p LEFT JOIN SALES s ON p.transNo = s.transNo WHERE s.transNo IS NULL) AS orphan_pay_sales;
-- Expected: 0 across all 9 columns

-- 4. Custom index & trigger counts
SELECT
    (SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_autoindex_%') AS custom_index_count,
    (SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger') AS trigger_count;
