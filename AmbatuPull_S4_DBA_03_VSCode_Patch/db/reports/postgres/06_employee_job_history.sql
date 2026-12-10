-- S4-DBA-03 Report 6: Employee Job History (PostgreSQL)
-- Bind $1=emp_no (nonblank, max 10 characters).
-- Includes inactive history rows and employees with no history (LEFT JOIN).
-- PostgreSQL's current JOBHISTORY schema has no deptCode; this report intentionally omits historical department.
-- Salary is sensitive: execute only after server-side jobhistory.view or Superadmin authorization.
SELECT
    e."empNo", e."lastName", e."firstName",
    h."effDate", h."jobCode", j."jobDesc", h."salary",
    h."status" AS "historyStatus",
    (h."empNo" IS NOT NULL) AS "hasJobHistory"
FROM public."EMPLOYEE" e
LEFT JOIN public."JOBHISTORY" h ON h."empNo" = e."empNo"
LEFT JOIN public."JOB" j ON j."jobCode" = h."jobCode"
WHERE e."empNo" = $1::varchar
ORDER BY h."effDate" ASC, h."jobCode" ASC;
