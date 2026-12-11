PRAGMA foreign_keys = ON;
BEGIN;

DROP TRIGGER IF EXISTS trg_customer_protect_referenced;
DROP TRIGGER IF EXISTS trg_customer_block_delete_referenced;
DROP TRIGGER IF EXISTS trg_sales_status_transition;

CREATE TRIGGER trg_sales_status_transition
BEFORE UPDATE ON SALES
BEGIN
    SELECT CASE
        WHEN NEW.transNo <> OLD.transNo AND (
            EXISTS (SELECT 1 FROM SALESDETAIL WHERE transNo = OLD.transNo)
            OR EXISTS (SELECT 1 FROM PAYMENT WHERE transNo = OLD.transNo)
        ) THEN RAISE(ABORT, 'Cannot modify transNo: sale has dependent detail lines or payments')
        WHEN OLD.status <> NEW.status AND (NEW.stamp IS NULL OR TRIM(NEW.stamp) = '' OR NEW.stamp = OLD.stamp) THEN
            RAISE(ABORT, 'Audit stamp must be updated when changing sale status')
        WHEN OLD.status = 'Inactive' AND NEW.status = 'Active' AND (
            SELECT status FROM CUSTOMER WHERE custNo = NEW.custNo
        ) IS NOT 'Active' THEN RAISE(ABORT, 'Cannot restore sale: referenced customer is inactive or missing')
        WHEN OLD.status = 'Inactive' AND NEW.status = 'Active' AND (
            SELECT status FROM EMPLOYEE WHERE empNo = NEW.empNo
        ) IS NOT 'Active' THEN RAISE(ABORT, 'Cannot restore sale: referenced employee is inactive or missing')
    END; -- trigger terminator
END; -- case terminator

COMMIT;
