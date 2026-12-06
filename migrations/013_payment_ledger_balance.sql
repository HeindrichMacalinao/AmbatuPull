-- [S4-DBA-02] Payment Ledger Table (PAYMENT) & Customer Balance View (SQLite)
-- Note: PAYMENT already exists in S1-DBA-02 base schema (ORNo, payDate, amount, transNo, status, stamp).
-- This migration ensures PAYMENT exists with strict constraints, adds index PAYMENT(transNo, status),
-- enforces overpayment/inactive-sale/no-hard-delete triggers, and creates v_sales_balance.
PRAGMA foreign_keys = ON;
BEGIN;

CREATE TABLE IF NOT EXISTS PAYMENT (
    ORNo VARCHAR(10) PRIMARY KEY,
    payDate DATE NOT NULL,
    amount DECIMAL(12,2) NOT NULL CHECK (amount > 0),
    transNo VARCHAR(10) NOT NULL REFERENCES SALES(transNo) ON DELETE RESTRICT,
    status VARCHAR(8) NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
    stamp VARCHAR(80) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_payment_transno_status ON PAYMENT (transNo, status);

-- Enforce amount > 0, valid status, active parent sale, and prevent overpayments on INSERT
DROP TRIGGER IF EXISTS trg_payment_before_insert;
CREATE TRIGGER trg_payment_before_insert
BEFORE INSERT ON PAYMENT
BEGIN -- Keep trigger delimiters from being stripped by the migration runner.
    SELECT CASE
        WHEN NEW.amount IS NULL OR ROUND(NEW.amount, 2) <= 0 THEN
            RAISE(ABORT, 'Payment amount must be greater than zero')
        WHEN NEW.status NOT IN ('Active', 'Inactive') THEN
            RAISE(ABORT, 'Invalid PAYMENT status')
        WHEN (SELECT status FROM SALES WHERE transNo = NEW.transNo) IS NOT 'Active' THEN
            RAISE(ABORT, 'Cannot record payment against an inactive or non-existent sale')
        WHEN NEW.status = 'Active' AND (
            SELECT hasMissingPrice FROM v_sales_summary WHERE transNo = NEW.transNo
        ) = 1 THEN
            RAISE(ABORT, 'Cannot apply active payment to a sale with missing line prices')
        WHEN NEW.status = 'Active' AND ROUND(
            COALESCE((SELECT SUM(amount) FROM PAYMENT WHERE transNo = NEW.transNo AND status = 'Active'), 0) + NEW.amount,
            2
        ) > ROUND(
            COALESCE((SELECT transactionTotal FROM v_sales_summary WHERE transNo = NEW.transNo), 0),
            2
        ) THEN
            RAISE(ABORT, 'Overpayment rejected: active payments exceed transaction total')
    END; -- Close the CASE expression; keep this line intact for the migration runner.

END; -- Preserve trigger terminator for the migration runner.

-- Enforce amount > 0, valid status, and prevent overpayments on UPDATE / reactivation
DROP TRIGGER IF EXISTS trg_payment_before_update;
CREATE TRIGGER trg_payment_before_update
BEFORE UPDATE ON PAYMENT
BEGIN -- Keep trigger delimiters from being stripped by the migration runner.
    SELECT CASE
        WHEN NEW.amount IS NULL OR ROUND(NEW.amount, 2) <= 0 THEN
            RAISE(ABORT, 'Payment amount must be greater than zero')
        WHEN NEW.status NOT IN ('Active', 'Inactive') THEN
            RAISE(ABORT, 'Invalid PAYMENT status')
        WHEN NEW.status = 'Active' AND (SELECT status FROM SALES WHERE transNo = NEW.transNo) IS NOT 'Active' THEN
            RAISE(ABORT, 'Cannot activate payment against an inactive sale')
        WHEN NEW.status = 'Active' AND (
            SELECT hasMissingPrice FROM v_sales_summary WHERE transNo = NEW.transNo
        ) = 1 THEN
            RAISE(ABORT, 'Cannot activate payment on a sale with missing line prices')
        WHEN NEW.status = 'Active' AND ROUND(
            COALESCE((SELECT SUM(amount) FROM PAYMENT WHERE transNo = NEW.transNo AND status = 'Active' AND ORNo != OLD.ORNo), 0) + NEW.amount,
            2
        ) > ROUND(
            COALESCE((SELECT transactionTotal FROM v_sales_summary WHERE transNo = NEW.transNo), 0),
            2
        ) THEN
            RAISE(ABORT, 'Overpayment rejected: active payments exceed transaction total')
    END; -- Close the CASE expression; keep this line intact for the migration runner.

END; -- Preserve trigger terminator for the migration runner.

-- Security: Prevent physical hard deletes on PAYMENT (use soft-delete status = 'Inactive')
DROP TRIGGER IF EXISTS trg_payment_prevent_delete;
CREATE TRIGGER trg_payment_prevent_delete
BEFORE DELETE ON PAYMENT
BEGIN -- Keep trigger delimiters from being stripped by the migration runner.
    SELECT RAISE(ABORT, 'Hard delete prohibited on PAYMENT; set status = ''Inactive'' instead');
END; -- Preserve trigger terminator for the migration runner.

DROP VIEW IF EXISTS v_sales_balance;
CREATE VIEW v_sales_balance AS
SELECT
    vs.transNo,
    vs.salesDate,
    vs.custNo,
    c.custName,
    vs.totalLines,
    vs.missingPriceCount,
    vs.hasMissingPrice,
    vs.transactionTotal,
    ROUND(COALESCE(p.totalPaid, 0), 2) AS totalPaid,
    CASE
        WHEN vs.hasMissingPrice = 1 THEN NULL
        ELSE ROUND(vs.transactionTotal - COALESCE(p.totalPaid, 0), 2)
    END AS balance,
    ROUND(
        SUM(
            CASE
                WHEN vs.hasMissingPrice = 1 THEN 0
                ELSE (vs.transactionTotal - COALESCE(p.totalPaid, 0))
            END
        ) OVER (PARTITION BY vs.custNo),
        2
    ) AS customerTotalBalance,
    vs.status,
    vs.stamp
FROM v_sales_summary vs
LEFT JOIN CUSTOMER c
    ON vs.custNo = c.custNo
LEFT JOIN (
    SELECT
        transNo,
        ROUND(SUM(amount), 2) AS totalPaid
    FROM PAYMENT
    WHERE status = 'Active'
    GROUP BY transNo
) p
    ON vs.transNo = p.transNo;

COMMIT;
