-- S4-DBA-03 Report 4: Active Employees (PostgreSQL)
-- Active means not soft-deleted and not separated.
-- Minimal directory projection; no salary, DOB, or gender.
SELECT empno AS "empNo", lastname AS "lastName", firstname AS "firstName",
       hiredate AS "hireDate", sepdate AS "sepDate", 'Active' AS status
FROM public.employee
WHERE NOT COALESCE(is_deleted, false) AND sepdate IS NULL
ORDER BY lastname ASC, firstname ASC, empno ASC;
