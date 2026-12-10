-- [S4-DBA-05] Referential Integrity & Deletion Constraint Verification for Sales, Details, and Payments (SQLite)
-- Rules:
--   1. Block hard delete & deactivation (status -> 'Inactive') or PK mutation of CUSTOMER / EMPLOYEE referenced by any SALES header.
--   2. Block hard delete of SALES header that has SALESDETAIL or PAYMENT records (ON DELETE RESTRICT + trigger guard).
--   3. Soft-deleting SALES (status -> 'Inactive') preserves child SALESDETAIL and PAYMENT rows untouched (no destructive cascade),
--      while blocking deactivation if Active payments exist (must void/deactivate payments first).
--   4. Restoring an Inactive SALES header requires an Active CUSTOMER and Active EMPLOYEE.
--   5. Block inserting or reactivating SALESDETAIL lines onto an Inactive SALES header (PAYMENT already guarded by S4-DBA-02).
PRAGMA foreign_keys = ON;
BEGIN;

-- 1. CUSTOMER protection: block deactivation & PK change when referenced by any SALES header
DROP TRIGGER IF EXISTS trg_customer_protect_referenced;
CREATE TRIGGER trg_customer_protect_referenced
BEFORE UPDATE ON CUSTOMER
BEGIN -- trigger body
    SELECT CASE
        WHEN NEW.custNo <> OLD.custNo AND EXISTS (
            SELECT 1 FROM SALES WHERE custNo = OLD.custNo
        ) THEN
            RAISE(ABORT, 'Cannot modify custNo: customer is referenced by existing sales records')
        WHEN OLD.status = 'Active' AND NEW.status = 'Inactive' AND EXISTS (
            SELECT 1 FROM SALES WHERE custNo = OLD.custNo
        ) THEN
            RAISE(ABORT, 'Cannot deactivate customer: customer is referenced by existing sales records')
    END; -- case terminator
END; -- trigger delimiter

-- Explicit DELETE guard on CUSTOMER (reinforces ON DELETE RESTRICT even if connection lacks PRAGMA)
DROP TRIGGER IF EXISTS trg_customer_block_delete_referenced;
CREATE TRIGGER trg_customer_block_delete_referenced
BEFORE DELETE ON CUSTOMER
BEGIN -- trigger body
    SELECT CASE
        WHEN EXISTS (SELECT 1 FROM SALES WHERE custNo = OLD.custNo) THEN
            RAISE(ABORT, 'Cannot delete customer: customer is referenced by existing sales records')
    END; -- case terminator
END; -- trigger delimiter

-- 2. EMPLOYEE protection: align with S3-DBA-04 and guard against deactivation / PK mutation when referenced by SALES
DROP TRIGGER IF EXISTS trg_employee_protect_sales_ref;
CREATE TRIGGER trg_employee_protect_sales_ref
BEFORE UPDATE ON EMPLOYEE
BEGIN -- trigger body
    SELECT CASE
        WHEN NEW.empNo <> OLD.empNo AND EXISTS (
            SELECT 1 FROM SALES WHERE empNo = OLD.empNo
        ) THEN
            RAISE(ABORT, 'Cannot modify empNo: employee is referenced by existing sales records')
        WHEN OLD.status = 'Active' AND NEW.status = 'Inactive' AND EXISTS (
            SELECT 1 FROM SALES WHERE empNo = OLD.empNo
        ) THEN
            RAISE(ABORT, 'Cannot deactivate employee: employee is referenced by existing sales records')
    END; -- case terminator
END; -- trigger delimiter

DROP TRIGGER IF EXISTS trg_employee_block_delete_sales_ref;
CREATE TRIGGER trg_employee_block_delete_sales_ref
BEFORE DELETE ON EMPLOYEE
BEGIN -- trigger body
    SELECT CASE
        WHEN EXISTS (SELECT 1 FROM SALES WHERE empNo = OLD.empNo) THEN
            RAISE(ABORT, 'Cannot delete employee: employee is referenced by existing sales records')
    END; -- case terminator
END; -- trigger delimiter

-- 3. SALES header protection: block hard delete when SALESDETAIL or PAYMENT records exist
DROP TRIGGER IF EXISTS trg_sales_block_delete_with_children;
CREATE TRIGGER trg_sales_block_delete_with_children
BEFORE DELETE ON SALES
BEGIN -- trigger body
    SELECT CASE
        WHEN EXISTS (SELECT 1 FROM SALESDETAIL WHERE transNo = OLD.transNo) THEN
            RAISE(ABORT, 'Cannot delete sale: detail lines exist; soft-delete by setting status = ''Inactive'' instead')
        WHEN EXISTS (SELECT 1 FROM PAYMENT WHERE transNo = OLD.transNo) THEN
            RAISE(ABORT, 'Cannot delete sale: payment records exist; soft-delete by setting status = ''Inactive'' instead')
    END; -- case terminator
END; -- trigger delimiter

-- 4. SALES soft-delete & restore rules (preserves child SALESDETAIL & PAYMENT records untouched)
DROP TRIGGER IF EXISTS trg_sales_status_transition;
CREATE TRIGGER trg_sales_status_transition
BEFORE UPDATE ON SALES
BEGIN -- trigger body
    SELECT CASE
        WHEN NEW.transNo <> OLD.transNo AND (
            EXISTS (SELECT 1 FROM SALESDETAIL WHERE transNo = OLD.transNo)
            OR EXISTS (SELECT 1 FROM PAYMENT WHERE transNo = OLD.transNo)
        ) THEN
            RAISE(ABORT, 'Cannot modify transNo: sale has dependent detail lines or payments')
        -- Block deactivating a sale that still has Active payments
        WHEN OLD.status = 'Active' AND NEW.status = 'Inactive' AND EXISTS (
            SELECT 1 FROM PAYMENT WHERE transNo = OLD.transNo AND status = 'Active'
        ) THEN
            RAISE(ABORT, 'Cannot deactivate sale with active payments; void/deactivate payments first')
        -- Require server-populated audit stamp on status change
        WHEN OLD.status <> NEW.status AND (NEW.stamp IS NULL OR TRIM(NEW.stamp) = '' OR NEW.stamp = OLD.stamp) THEN
            RAISE(ABORT, 'Audit stamp must be updated when changing sale status')
        -- Restoring an Inactive sale requires Active customer and Active employee
        WHEN OLD.status = 'Inactive' AND NEW.status = 'Active' AND (
            SELECT status FROM CUSTOMER WHERE custNo = NEW.custNo
        ) IS NOT 'Active' THEN
            RAISE(ABORT, 'Cannot restore sale: referenced customer is inactive or missing')
        WHEN OLD.status = 'Inactive' AND NEW.status = 'Active' AND (
            SELECT status FROM EMPLOYEE WHERE empNo = NEW.empNo
        ) IS NOT 'Active' THEN
            RAISE(ABORT, 'Cannot restore sale: referenced employee is inactive or missing')
    END; -- case terminator
END; -- trigger delimiter

-- 5. Block adding or reactivating SALESDETAIL lines onto an Inactive SALES header
DROP TRIGGER IF EXISTS trg_salesdetail_require_active_sale_ins;
CREATE TRIGGER trg_salesdetail_require_active_sale_ins
BEFORE INSERT ON SALESDETAIL
BEGIN -- trigger body
    SELECT CASE
        WHEN NEW.status = 'Active' AND (
            SELECT status FROM SALES WHERE transNo = NEW.transNo
        ) IS NOT 'Active' THEN
            RAISE(ABORT, 'Cannot add active detail line to an inactive or non-existent sale')
    END; -- case terminator
END; -- trigger delimiter

DROP TRIGGER IF EXISTS trg_salesdetail_require_active_sale_upd;
CREATE TRIGGER trg_salesdetail_require_active_sale_upd
BEFORE UPDATE ON SALESDETAIL
BEGIN -- trigger body
    SELECT CASE
        WHEN NEW.status = 'Active' AND (
            SELECT status FROM SALES WHERE transNo = NEW.transNo
        ) IS NOT 'Active' THEN
            RAISE(ABORT, 'Cannot activate detail line on an inactive or non-existent sale')
    END; -- case terminator
END; -- trigger delimiter

COMMIT;
