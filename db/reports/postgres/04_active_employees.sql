-- S4-DBA-03 Report 4: Active Employees (PostgreSQL)
-- Active means status='Active' AND dateSeparated IS NULL. Soft-deleted employees are excluded.
-- Minimal directory projection; no salary, DOB, or gender.
SELECT "empNo", "lastName", "firstName", "dateHired" AS "hireDate",
       "dateSeparated" AS "sepDate", "status"
FROM public."EMPLOYEE"
WHERE "status" = 'Active' AND "dateSeparated" IS NULL
ORDER BY "lastName" ASC, "firstName" ASC, "empNo" ASC;
