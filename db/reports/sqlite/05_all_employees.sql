-- S4-DBA-03 Report 5: All Employees (SQLite)
-- Includes active, inactive, and separated employees; no salary/DOB/gender fields.
SELECT empNo, lastName, firstName, hireDate, sepDate, status
FROM EMPLOYEE
ORDER BY lastName ASC, firstName ASC, empNo ASC;
