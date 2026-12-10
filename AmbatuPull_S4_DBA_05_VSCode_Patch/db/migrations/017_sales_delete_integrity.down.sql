-- Rollback [S4-DBA-05] Referential Integrity & Deletion Constraint Triggers (SQLite)
BEGIN;

DROP TRIGGER IF EXISTS trg_salesdetail_require_active_sale_upd;
DROP TRIGGER IF EXISTS trg_salesdetail_require_active_sale_ins;
DROP TRIGGER IF EXISTS trg_sales_status_transition;
DROP TRIGGER IF EXISTS trg_sales_block_delete_with_children;
DROP TRIGGER IF EXISTS trg_employee_block_delete_sales_ref;
DROP TRIGGER IF EXISTS trg_employee_protect_sales_ref;
DROP TRIGGER IF EXISTS trg_customer_block_delete_referenced;
DROP TRIGGER IF EXISTS trg_customer_protect_referenced;

COMMIT;
