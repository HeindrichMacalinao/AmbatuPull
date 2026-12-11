-- S4-DBA-03 Report 5: All Employees (PostgreSQL)
-- Includes active, separated, and soft-deleted employees; minimal directory projection.
SELECT empno AS "empNo", lastname AS "lastName", firstname AS "firstName",
       hiredate AS "hireDate", sepdate AS "sepDate",
       CASE WHEN COALESCE(is_deleted, false) OR sepdate IS NOT NULL
            THEN 'Inactive' ELSE 'Active' END AS status
FROM public.employee
ORDER BY lastname ASC, firstname ASC, empno ASC;
