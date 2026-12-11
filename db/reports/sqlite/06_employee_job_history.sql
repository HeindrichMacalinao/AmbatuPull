-- S4-DBA-03 Report 6: Employee Job History (SQLite)
-- Bind :emp_no (nonblank, max 10 characters) as a parameter.
-- Includes inactive history rows for a complete audit trail; status is returned explicitly.
-- LEFT JOIN preserves an employee with no job-history rows.
-- Salary is sensitive: execute only after server-side jobhistory.view or Superadmin authorization.
SELECT
    e.empNo,
    e.lastName,
    e.firstName,
    h.effDate,
    h.jobCode,
    j.jobDesc,
    h.salary,
    h.status AS historyStatus,
    CASE WHEN h.empNo IS NULL THEN 0 ELSE 1 END AS hasJobHistory
FROM EMPLOYEE e
LEFT JOIN JOBHISTORY h ON h.empNo = e.empNo
LEFT JOIN JOB j ON j.jobCode = h.jobCode
WHERE e.empNo = :emp_no
ORDER BY h.effDate ASC, h.jobCode ASC;
