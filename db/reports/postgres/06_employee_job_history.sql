-- S4-DBA-03 Report 6: Employee Job History (PostgreSQL)
-- Bind $1=emp_no (nonblank, max 10 characters).
-- Includes soft-deleted history rows and employees with no history (LEFT JOIN).
-- Salary is sensitive: execute only after server-side jobhistory.view or Superadmin authorization.
SELECT
    e.empno AS "empNo", e.lastname AS "lastName", e.firstname AS "firstName",
    h.effdate AS "effDate", h.jobcode AS "jobCode", j.jobdesc AS "jobDesc",
    h.deptcode AS "deptCode", d.deptname AS "deptName", h.salary,
    CASE WHEN COALESCE(h.is_deleted, false) THEN 'Inactive' ELSE 'Active' END AS "historyStatus",
    (h.empno IS NOT NULL) AS "hasJobHistory"
FROM public.employee e
LEFT JOIN public.jobhistory h ON h.empno = e.empno
LEFT JOIN public.job j ON j.jobcode = h.jobcode
LEFT JOIN public.department d ON d.deptcode = h.deptcode
WHERE e.empno = $1::varchar
ORDER BY h.effdate ASC, h.jobcode ASC;
