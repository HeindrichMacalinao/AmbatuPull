-- Rollback [S4-DBA-02] Payment Ledger View, Triggers & Index (SQLite)
-- Note: Preserves existing PAYMENT table data from S1-DBA-02 unless explicitly dropped.
-- The migration runner wraps rollback scripts in a transaction.

DROP VIEW IF EXISTS v_sales_balance;
DROP TRIGGER IF EXISTS trg_payment_prevent_delete;
DROP TRIGGER IF EXISTS trg_payment_before_update;
DROP TRIGGER IF EXISTS trg_payment_before_insert;
DROP INDEX IF EXISTS idx_payment_transno_status;
