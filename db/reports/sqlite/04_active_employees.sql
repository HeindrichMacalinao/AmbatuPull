-- S4-DBA-03 Report 4: Active Employees (SQLite)
-- Active means status='Active' AND sepDate IS NULL. Soft-deleted employees are excluded.
-- Only directory fields needed by this report are selected; no salary/DOB/gender.
SELECT empNo, lastName, firstName, hireDate, sepDate, status
FROM EMPLOYEE
WHERE status = 'Active'
  AND sepDate IS NULL
ORDER BY lastName ASC, firstName ASC, empNo ASC;
