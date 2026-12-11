-- Rollback [S4-DBA-03] only the indexes introduced by this ticket.
-- The SQLite migration runner wraps this script in its own transaction.
DROP INDEX IF EXISTS idx_s4_employee_active_directory;
DROP INDEX IF EXISTS idx_s4_pricehist_product_status_effdate;
DROP INDEX IF EXISTS idx_s4_salesdetail_active_trans_product;
DROP INDEX IF EXISTS idx_s4_sales_active_date_customer;
