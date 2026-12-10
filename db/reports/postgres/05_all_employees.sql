-- S4-DBA-03 Report 5: All Employees (PostgreSQL)
-- Includes active, inactive, and separated employees; minimal directory projection.
SELECT "empNo", "lastName", "firstName", "dateHired" AS "hireDate",
       "dateSeparated" AS "sepDate", "status"
FROM public."EMPLOYEE"
ORDER BY "lastName" ASC, "firstName" ASC, "empNo" ASC;
