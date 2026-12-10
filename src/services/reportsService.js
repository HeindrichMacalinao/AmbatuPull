'use strict';

const dbPool = require('../db/pool');

async function assertReportRight(pool, requester, rightCode) {
  if (!requester || !requester.role) {
    const err = new Error('Unauthorized: authentication required');
    err.status = 401;
    throw err;
  }

  if (requester.role === 'Superadmin' || requester.role === 'Admin') {
    return;
  }

  if (requester.rights && Array.isArray(requester.rights)) {
    if (requester.rights.includes(rightCode) || requester.rights.includes('*')) {
      return;
    }
  }

  const userId = requester.userId ?? requester.userid;
  const { rows } = await pool.query(
    "SELECT 1 FROM user_permission WHERE userId = $1 AND rightCode = $2 AND status = 'Active'",
    [userId, rightCode]
  );

  if (rows.length === 0) {
    const err = new Error(`Forbidden: missing required permission '${rightCode}'`);
    err.status = 403;
    throw err;
  }
}

/**
 * GET /api/reports/product-master (§3.7 Figure 29, S4-DEV-04)
 */
async function getProductMasterReport({ requester } = {}) {
  const pool = dbPool.getPool();
  await assertReportRight(pool, requester, 'report.product_master');

  const { rows } = await pool.query(
    `SELECT p.prodCode, p.description, p.unit,
            (
              SELECT ph.unitPrice
              FROM PRICEHIST ph
              WHERE ph.prodCode = p.prodCode
                AND ph.status = 'Active'
                AND ph.effDate <= CURRENT_DATE
              ORDER BY ph.effDate DESC
              LIMIT 1
            ) AS currentPrice
     FROM PRODUCT p
     WHERE p.status = 'Active'
     ORDER BY p.prodCode ASC`
  );

  const items = rows.map((r) => ({
    prodCode: r.prodCode ?? r.prodcode,
    description: r.description ?? null,
    unit: r.unit ?? null,
    currentPrice:
      r.currentPrice !== null && r.currentPrice !== undefined
        ? Number(r.currentPrice ?? r.currentprice)
        : null,
  }));

  return {
    reportTitle: 'Product Master List',
    generatedAt: new Date().toISOString(),
    rows: items,
    total: items.length,
  };
}

/**
 * GET /api/reports/active-employees (§3.7 Figure 31, S4-DEV-04)
 */
async function getActiveEmployeesReport({ requester } = {}) {
  const pool = dbPool.getPool();
  await assertReportRight(pool, requester, 'report.active_emp');

  const { rows } = await pool.query(
    `SELECT empNo, lastName, firstName, gender, birthDate, hireDate
     FROM EMPLOYEE
     WHERE status = 'Active'
       AND (sepDate IS NULL OR TRIM(sepDate) = '')
     ORDER BY lastName ASC, firstName ASC`
  );

  const employees = rows.map((r) => ({
    empNo: r.empNo ?? r.empno,
    lastName: r.lastName ?? r.lastname,
    firstName: r.firstName ?? r.firstname,
    gender: r.gender ?? null,
    birthDate: r.birthDate ?? r.birthdate ?? null,
    hireDate: r.hireDate ?? r.hiredate ?? null,
  }));

  return {
    reportTitle: 'Active Employees Report',
    generatedAt: new Date().toISOString(),
    rows: employees,
    total: employees.length,
  };
}

/**
 * GET /api/reports/all-employees (§3.7 Figure 32, S4-DEV-04)
 */
async function getAllEmployeesReport({ requester } = {}) {
  const pool = dbPool.getPool();
  await assertReportRight(pool, requester, 'report.all_emp');

  const { rows } = await pool.query(
    `SELECT empNo, lastName, firstName, gender, birthDate, hireDate, sepDate, status
     FROM EMPLOYEE
     ORDER BY empNo ASC`
  );

  const employees = rows.map((r) => ({
    empNo: r.empNo ?? r.empno,
    lastName: r.lastName ?? r.lastname,
    firstName: r.firstName ?? r.firstname,
    gender: r.gender ?? null,
    birthDate: r.birthDate ?? r.birthdate ?? null,
    hireDate: r.hireDate ?? r.hiredate ?? null,
    sepDate: r.sepDate ?? r.sepdate ?? null,
    status: r.status,
  }));

  return {
    reportTitle: 'All Employees Report',
    generatedAt: new Date().toISOString(),
    rows: employees,
    total: employees.length,
  };
}

/**
 * GET /api/reports/employee-job-history/:empNo (§3.7 Figure 33, RA 10173, S4-DEV-04)
 */
async function getEmployeeJobHistoryReport({ empNo, requester } = {}) {
  const pool = dbPool.getPool();
  await assertReportRight(pool, requester, 'report.emp_job_history');

  const trimmedNo = typeof empNo === 'string' ? empNo.trim() : '';
  if (!trimmedNo) {
    const err = new Error('Employee number is required');
    err.status = 400;
    throw err;
  }

  const empRes = await pool.query(
    'SELECT empNo, lastName, firstName, hireDate, sepDate, status FROM EMPLOYEE WHERE empNo = $1',
    [trimmedNo]
  );
  if (empRes.rows.length === 0) {
    const err = new Error('Employee not found');
    err.status = 404;
    throw err;
  }

  const emp = empRes.rows[0];
  const { rows } = await pool.query(
    `SELECT jh.effDate, jh.jobCode, j.jobDesc, jh.deptCode, d.deptName, jh.salary, jh.status
     FROM JOBHISTORY jh
     LEFT JOIN JOB j ON j.jobCode = jh.jobCode
     LEFT JOIN DEPARTMENT d ON d.deptCode = jh.deptCode
     WHERE jh.empNo = $1 AND jh.status = 'Active'
     ORDER BY jh.effDate DESC`,
    [trimmedNo]
  );

  const history = rows.map((r) => ({
    effDate: r.effDate ?? r.effdate,
    jobCode: r.jobCode ?? r.jobcode,
    jobDesc: r.jobDesc ?? r.jobdesc ?? null,
    deptCode: r.deptCode ?? r.deptcode ?? null,
    deptName: r.deptName ?? r.deptname ?? null,
    salary: r.salary !== null && r.salary !== undefined ? Number(r.salary) : null,
    status: r.status,
  }));

  return {
    reportTitle: 'Employee Job History Report',
    generatedAt: new Date().toISOString(),
    employee: {
      empNo: emp.empNo ?? emp.empno,
      lastName: emp.lastName ?? emp.lastname,
      firstName: emp.firstName ?? emp.firstname,
      hireDate: emp.hireDate ?? emp.hiredate ?? null,
      sepDate: emp.sepDate ?? emp.sepdate ?? null,
      status: emp.status,
    },
    rows: history,
    total: history.length,
  };
}

module.exports = {
  assertReportRight,
  getProductMasterReport,
  getActiveEmployeesReport,
  getAllEmployeesReport,
  getEmployeeJobHistoryReport,
};
