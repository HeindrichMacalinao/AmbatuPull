-- Verification Script for [S4-DBA-05]
-- Tests:
--   1. Non-destructive orphan scan across SALES, SALESDETAIL, and PAYMENT
--   2. Unreferenced CUSTOMER and EMPLOYEE can be deactivated & deleted
--   3. Soft-deleting a SALES header sets status = 'Inactive' with audit stamp, preserves all child lines & payments,
--      and excludes the sale from v_sales_summary and v_sales_balance
--   4. Restoring an Inactive SALES header succeeds when CUSTOMER and EMPLOYEE are Active
--   5. Cleanup deletes unreferenced test sale header + unreferenced test customer/employee, then ROLLBACK leaves zero test data.

PRAGMA foreign_keys = ON;
BEGIN TRANSACTION;

-- 1. Non-destructive orphaned record audit (read-only)
SELECT
    (SELECT COUNT(*) FROM SALES s LEFT JOIN CUSTOMER c ON s.custNo = c.custNo WHERE c.custNo IS NULL) AS orphaned_sales_customer,
    (SELECT COUNT(*) FROM SALES s LEFT JOIN EMPLOYEE e ON s.empNo = e.empNo WHERE e.empNo IS NULL) AS orphaned_sales_employee,
    (SELECT COUNT(*) FROM SALESDETAIL sd LEFT JOIN SALES s ON sd.transNo = s.transNo WHERE s.transNo IS NULL) AS orphaned_salesdetail,
    (SELECT COUNT(*) FROM PAYMENT p LEFT JOIN SALES s ON p.transNo = s.transNo WHERE s.transNo IS NULL) AS orphaned_payment;
-- Expected: 0 | 0 | 0 | 0

-- 2. Confirm all 8 referential integrity & lifecycle triggers exist
SELECT name
FROM sqlite_master
WHERE type = 'trigger'
  AND name IN (
      'trg_customer_protect_referenced',
      'trg_customer_block_delete_referenced',
      'trg_employee_protect_sales_ref',
      'trg_employee_block_delete_sales_ref',
      'trg_sales_block_delete_with_children',
      'trg_sales_status_transition',
      'trg_salesdetail_require_active_sale_ins',
      'trg_salesdetail_require_active_sale_upd'
  )
ORDER BY name;
-- Expected: 8 trigger rows

-- 3. Insert isolated test fixtures (referenced & unreferenced entities)
INSERT INTO CUSTOMER (custNo, custName, address, payTerms, status, stamp) VALUES
('C-D01', 'Referenced Cust',   'Manila', 'Net 30', 'Active', 'CREATED verify 2026-11-28'),
('C-D02', 'Unreferenced Cust', 'Manila', 'COD',    'Active', 'CREATED verify 2026-11-28');

INSERT INTO EMPLOYEE (empNo, lastName, firstName, gender, birthDate, hireDate, sepDate, status, stamp) VALUES
('E-D01', 'Ref',   'SalesRep', 'M', '1993-04-12', '2022-01-10', NULL, 'Active', 'CREATED verify 2026-11-28'),
('E-D02', 'Unref', 'Staff',    'F', '1996-07-22', '2024-02-01', NULL, 'Active', 'CREATED verify 2026-11-28');

INSERT INTO PRODUCT (prodCode, description, unit, status, stamp) VALUES
('P-D01', 'Integrity Test Item', 'pcs', 'Active', 'CREATED verify 2026-11-28');

INSERT INTO PRICEHIST (prodCode, effDate, unitPrice, status, stamp) VALUES
('P-D01', '2026-01-01', 150.00, 'Active', 'CREATED verify 2026-11-28');

-- Sale S-D01 has 2 detail lines (total 450.00) and 1 payment (450.00, initially Active, then voided before sale soft-delete)
-- Sale S-D02 has neither detail lines nor payments (can be hard deleted)
INSERT INTO SALES (transNo, salesDate, custNo, empNo, status, stamp) VALUES
('S-D01', '2026-02-10', 'C-D01', 'E-D01', 'Active', 'CREATED verify 2026-11-28'),
('S-D02', '2026-02-11', 'C-D01', 'E-D01', 'Active', 'CREATED verify 2026-11-28');

INSERT INTO SALESDETAIL (transNo, prodCode, quantity, status, stamp) VALUES
('S-D01', 'P-D01', 3, 'Active', 'CREATED verify 2026-11-28');

INSERT INTO PAYMENT (ORNo, payDate, amount, transNo, status, stamp) VALUES
('OR-D01', '2026-02-10', 450.00, 'S-D01', 'Active', 'CREATED verify 2026-11-28');

-- 4. Verify unreferenced CUSTOMER and EMPLOYEE can be deactivated & deleted
UPDATE CUSTOMER SET status = 'Inactive', stamp = 'DELETED verify 2026-11-28' WHERE custNo = 'C-D02';
DELETE FROM CUSTOMER WHERE custNo = 'C-D02';

UPDATE EMPLOYEE SET status = 'Inactive', stamp = 'DELETED verify 2026-11-28' WHERE empNo = 'E-D02';
DELETE FROM EMPLOYEE WHERE empNo = 'E-D02';

SELECT
    (SELECT COUNT(*) FROM CUSTOMER WHERE custNo = 'C-D02') AS unref_cust_remaining,
    (SELECT COUNT(*) FROM EMPLOYEE WHERE empNo = 'E-D02') AS unref_emp_remaining;
-- Expected: 0 | 0

-- 5. Verify sale with no lines & no payments (S-D02) can be hard deleted
DELETE FROM SALES WHERE transNo = 'S-D02';
SELECT COUNT(*) AS empty_sale_remaining FROM SALES WHERE transNo = 'S-D02';
-- Expected: 0

-- 6. Soft-delete S-D01 (void payment first per rule, then deactivate sale with updated audit stamp)
UPDATE PAYMENT SET status = 'Inactive', stamp = 'DELETED verify 2026-11-28' WHERE ORNo = 'OR-D01';
UPDATE SALES   SET status = 'Inactive', stamp = 'DELETED verify 2026-11-28' WHERE transNo = 'S-D01';

-- Confirm S-D01 is excluded from v_sales_summary & v_sales_balance, while child lines & payments remain intact
SELECT
    (SELECT COUNT(*) FROM v_sales_summary WHERE transNo = 'S-D01') AS active_summary_count,
    (SELECT COUNT(*) FROM v_sales_balance WHERE transNo = 'S-D01') AS active_balance_count,
    (SELECT COUNT(*) FROM SALESDETAIL WHERE transNo = 'S-D01' AND quantity = 3) AS preserved_line_count,
    (SELECT COUNT(*) FROM PAYMENT WHERE transNo = 'S-D01' AND amount = 450.00) AS preserved_payment_count;
-- Expected: 0 | 0 | 1 | 1

-- 7. Restore S-D01 and verify it reappears in v_sales_summary
UPDATE SALES SET status = 'Active', stamp = 'RESTORED verify 2026-11-28' WHERE transNo = 'S-D01';
SELECT transNo, transactionTotal, status FROM v_sales_summary WHERE transNo = 'S-D01';
-- Expected: S-D01 | 450.0 | Active

ROLLBACK;
