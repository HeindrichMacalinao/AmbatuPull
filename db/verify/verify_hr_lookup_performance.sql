-- S3-DBA-06 SQLite plan inspection.
-- LOCAL/DISPOSABLE BENCHMARK DATABASE ONLY. Do not run on production.
-- Run ANALYZE first (or use profile_hr_queries.py, which does this on copies).
-- Values are stored in a temporary table so the script works with SQLite CLI
-- and Python runners without shell-specific parameter commands.

CREATE TEMP TABLE _verify_params (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
INSERT INTO _verify_params (name, value) VALUES
    ('likePattern', '%Garcia%'),
    ('empNo', 'E-001'),
    ('historyEmpNo', 'E-000005'),
    ('asOfDate', '2026-11-26'),
    ('jobCode', 'BJOB-01'),
    ('deptCode', 'BDEP-01');

ANALYZE;

-- Employee substring search. A leading wildcard prevents a B-tree seek.
EXPLAIN QUERY PLAN
SELECT empNo, lastName, firstName, status
FROM EMPLOYEE
WHERE status = 'Active'
  AND lastName LIKE (SELECT value FROM _verify_params WHERE name = 'likePattern');

-- Exact employee primary-key lookup.
EXPLAIN QUERY PLAN
SELECT empNo, lastName, firstName, status
FROM EMPLOYEE
WHERE empNo = (SELECT value FROM _verify_params WHERE name = 'empNo');

-- Employee career timeline in descending effective-date order.
EXPLAIN QUERY PLAN
SELECT empNo, jobCode, deptCode, salary, effDate, status
FROM JOBHISTORY
WHERE empNo = (SELECT value FROM _verify_params WHERE name = 'historyEmpNo')
  AND status = 'Active'
ORDER BY effDate DESC;

-- S3-DBA-02 current job/salary as of a caller-supplied date.
EXPLAIN QUERY PLAN
SELECT empNo, jobCode, deptCode, salary, effDate
FROM JOBHISTORY
WHERE empNo = (SELECT value FROM _verify_params WHERE name = 'empNo')
  AND status = 'Active'
  AND effDate <= (SELECT value FROM _verify_params WHERE name = 'asOfDate')
ORDER BY effDate DESC
LIMIT 1;

-- Batch active employee career query; JOBHISTORY.deptCode is historical in SQLite.
EXPLAIN QUERY PLAN
WITH ranked AS (
    SELECT jh.empNo, jh.jobCode, jh.deptCode, jh.salary, jh.effDate,
           ROW_NUMBER() OVER (
               PARTITION BY jh.empNo
               ORDER BY jh.effDate DESC, jh.jobCode
           ) AS rn
    FROM JOBHISTORY AS jh
    WHERE jh.status = 'Active'
      AND jh.effDate <= (SELECT value FROM _verify_params WHERE name = 'asOfDate')
)
SELECT e.empNo, r.jobCode, j.jobDesc, r.deptCode,
       d.deptName, r.salary, r.effDate
FROM v_active_employees AS e
LEFT JOIN ranked AS r ON r.empNo = e.empNo AND r.rn = 1
LEFT JOIN JOB AS j ON j.jobCode = r.jobCode
LEFT JOIN DEPARTMENT AS d ON d.deptCode = r.deptCode
ORDER BY e.empNo;

-- Child-side FK lookups used by S3-DBA-04 guards.
EXPLAIN QUERY PLAN SELECT 1 FROM JOBHISTORY
WHERE jobCode = (SELECT value FROM _verify_params WHERE name = 'jobCode') LIMIT 1;
EXPLAIN QUERY PLAN SELECT 1 FROM JOBHISTORY
WHERE deptCode = (SELECT value FROM _verify_params WHERE name = 'deptCode') LIMIT 1;
