-- [S4-DBA-03] Executive BI report indexes (main SQLite migration runner).
-- Adds only indexes that support the seven report access paths.
-- Existing S3-DBA-01 JOBHISTORY(empNo, effDate, status) index is reused for Report 6.
BEGIN;

CREATE INDEX idx_s4_sales_active_date_customer
    ON SALES (salesDate, custNo, transNo)
    WHERE status = 'Active';

CREATE INDEX idx_s4_salesdetail_active_trans_product
    ON SALESDETAIL (transNo, prodCode, quantity)
    WHERE status = 'Active';

CREATE INDEX idx_s4_pricehist_product_status_effdate
    ON PRICEHIST (prodCode, status, effDate DESC, unitPrice);

CREATE INDEX idx_s4_employee_active_directory
    ON EMPLOYEE (lastName, firstName, empNo)
    WHERE status = 'Active' AND sepDate IS NULL;

COMMIT;
