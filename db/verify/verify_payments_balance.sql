-- Verification Script for [S4-DBA-02]
-- Tests: no payment, partial, full, multiple payments, inactive payment excluded,
-- missing price balance NULL, index usage, and clean ROLLBACK leaving zero test data.

PRAGMA foreign_keys = ON;
BEGIN TRANSACTION;

-- 1. Confirm PAYMENT table, index, and v_sales_balance view exist
SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'PAYMENT';
-- Expected: PAYMENT

SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_payment_transno_status';
-- Expected: idx_payment_transno_status

SELECT name FROM sqlite_master WHERE type = 'view' AND name = 'v_sales_balance';
-- Expected: v_sales_balance

-- 2. Insert isolated test fixtures
INSERT INTO CUSTOMER (custNo, custName, address, payTerms, status, stamp)
VALUES ('C-P99', 'Verify Balance Corp', 'Test Addr', 'Net 30', 'Active', 'CREATED verify 2026-11-28');

INSERT INTO EMPLOYEE (empNo, lastName, firstName, gender, birthDate, hireDate, sepDate, status, stamp)
VALUES ('E-P99', 'Tester', 'Payment', 'M', '1990-01-01', '2020-01-01', NULL, 'Active', 'CREATED verify 2026-11-28');

INSERT INTO PRODUCT (prodCode, description, unit, status, stamp) VALUES
('P-P01', 'Standard Priced Item', 'pcs', 'Active', 'CREATED verify 2026-11-28'),
('P-P02', 'Unpriced Item', 'pcs', 'Active', 'CREATED verify 2026-11-28');

INSERT INTO PRICEHIST (prodCode, effDate, unitPrice, status, stamp) VALUES
('P-P01', '2026-01-01', 100.00, 'Active', 'CREATED verify 2026-11-28');

-- Sales:
-- S-NOPAY  : 100.00 total, 0.00 paid -> balance 100.00
-- S-PART   : 200.00 total, 50.00 + 25.00 active (plus 40.00 inactive ignored) -> 75.00 paid, balance 125.00
-- S-FULL   : 100.00 total, 60.00 + 40.00 active -> 100.00 paid, balance 0.00
-- S-NOPRICE: missing price -> balance NULL
INSERT INTO SALES (transNo, salesDate, custNo, empNo, status, stamp) VALUES
('S-NOPAY',   '2026-02-01', 'C-P99', 'E-P99', 'Active', 'CREATED verify 2026-11-28'),
('S-PART',    '2026-02-01', 'C-P99', 'E-P99', 'Active', 'CREATED verify 2026-11-28'),
('S-FULL',    '2026-02-01', 'C-P99', 'E-P99', 'Active', 'CREATED verify 2026-11-28'),
('S-NOPRICE', '2026-02-01', 'C-P99', 'E-P99', 'Active', 'CREATED verify 2026-11-28');

INSERT INTO SALESDETAIL (transNo, prodCode, quantity, status, stamp) VALUES
('S-NOPAY',   'P-P01', 1, 'Active', 'CREATED verify 2026-11-28'),
('S-PART',    'P-P01', 2, 'Active', 'CREATED verify 2026-11-28'),
('S-FULL',    'P-P01', 1, 'Active', 'CREATED verify 2026-11-28'),
('S-NOPRICE', 'P-P02', 1, 'Active', 'CREATED verify 2026-11-28');

INSERT INTO PAYMENT (ORNo, payDate, amount, transNo, status, stamp) VALUES
('OR-T01', '2026-02-02', 50.00, 'S-PART', 'Active',   'CREATED verify 2026-11-28'),
('OR-T02', '2026-02-03', 25.00, 'S-PART', 'Active',   'CREATED verify 2026-11-28'),
('OR-T03', '2026-02-04', 40.00, 'S-PART', 'Inactive', 'DELETED verify 2026-11-28'),
('OR-T04', '2026-02-02', 60.00, 'S-FULL', 'Active',   'CREATED verify 2026-11-28'),
('OR-T05', '2026-02-05', 40.00, 'S-FULL', 'Active',   'CREATED verify 2026-11-28');

-- 3. Verify v_sales_balance output
SELECT transNo, transactionTotal, totalPaid, balance, customerTotalBalance, hasMissingPrice
FROM v_sales_balance
WHERE transNo IN ('S-NOPAY', 'S-PART', 'S-FULL', 'S-NOPRICE')
ORDER BY transNo;
/* Expected v_sales_balance rows:
   S-FULL    | 100.0 | 100.0 | 0.0   | 225.0 | 0
   S-NOPAY   | 100.0 | 0.0   | 100.0 | 225.0 | 0
   S-NOPRICE | 0.0   | 0.0   | NULL  | 225.0 | 1
   S-PART    | 200.0 | 75.0  | 125.0 | 225.0 | 0
*/

-- 4. Verify index usage on PAYMENT(transNo, status)
EXPLAIN QUERY PLAN
SELECT * FROM v_sales_balance WHERE transNo = 'S-PART';

ROLLBACK;
