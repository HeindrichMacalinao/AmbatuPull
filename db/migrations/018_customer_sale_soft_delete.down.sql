DROP TRIGGER IF EXISTS trg_customer_protect_referenced;
CREATE TRIGGER trg_customer_protect_referenced
BEFORE UPDATE ON CUSTOMER
BEGIN
    SELECT CASE
        WHEN NEW.custNo <> OLD.custNo AND EXISTS (SELECT 1 FROM SALES WHERE custNo = OLD.custNo)
            THEN RAISE(ABORT, 'Cannot modify custNo: customer is referenced by existing sales records')
        WHEN OLD.status = 'Active' AND NEW.status = 'Inactive' AND EXISTS (SELECT 1 FROM SALES WHERE custNo = OLD.custNo)
            THEN RAISE(ABORT, 'Cannot deactivate customer: customer is referenced by existing sales records')
    END; -- case terminator
END; -- trigger terminator

DROP TRIGGER IF EXISTS trg_customer_block_delete_referenced;
CREATE TRIGGER trg_customer_block_delete_referenced
BEFORE DELETE ON CUSTOMER
BEGIN
    SELECT CASE
        WHEN EXISTS (SELECT 1 FROM SALES WHERE custNo = OLD.custNo)
            THEN RAISE(ABORT, 'Cannot delete customer: customer is referenced by existing sales records')
    END; -- case terminator
END; -- trigger terminator

DROP TRIGGER IF EXISTS trg_sales_status_transition;
CREATE TRIGGER trg_sales_status_transition
BEFORE UPDATE ON SALES
BEGIN
    SELECT CASE
        WHEN NEW.transNo <> OLD.transNo AND (
            EXISTS (SELECT 1 FROM SALESDETAIL WHERE transNo = OLD.transNo)
            OR EXISTS (SELECT 1 FROM PAYMENT WHERE transNo = OLD.transNo)
        ) THEN RAISE(ABORT, 'Cannot modify transNo: sale has dependent detail lines or payments')
        WHEN OLD.status = 'Active' AND NEW.status = 'Inactive' AND EXISTS (
            SELECT 1 FROM PAYMENT WHERE transNo = OLD.transNo AND status = 'Active'
        ) THEN RAISE(ABORT, 'Cannot deactivate sale with active payments; void/deactivate payments first')
        WHEN OLD.status <> NEW.status AND (NEW.stamp IS NULL OR TRIM(NEW.stamp) = '' OR NEW.stamp = OLD.stamp) THEN
            RAISE(ABORT, 'Audit stamp must be updated when changing sale status')
        WHEN OLD.status = 'Inactive' AND NEW.status = 'Active' AND (
            SELECT status FROM CUSTOMER WHERE custNo = NEW.custNo
        ) IS NOT 'Active' THEN RAISE(ABORT, 'Cannot restore sale: referenced customer is inactive or missing')
        WHEN OLD.status = 'Inactive' AND NEW.status = 'Active' AND (
            SELECT status FROM EMPLOYEE WHERE empNo = NEW.empNo
        ) IS NOT 'Active' THEN RAISE(ABORT, 'Cannot restore sale: referenced employee is inactive or missing')
    END; -- case terminator
END; -- trigger terminator
