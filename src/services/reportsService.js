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

  const items = rows.map((r) => {
    const rawPrice = r.currentPrice ?? r.currentprice;
    return {
      prodCode: r.prodCode ?? r.prodcode,
      description: r.description ?? null,
      unit: r.unit ?? null,
      currentPrice: rawPrice !== null && rawPrice !== undefined ? Number(rawPrice) : null,
    };
  });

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
    `SELECT empNo, lastName, firstName, hireDate
     FROM EMPLOYEE
     WHERE status = 'Active'
       AND (sepDate IS NULL OR TRIM(sepDate) = '')
     ORDER BY lastName ASC, firstName ASC, empNo ASC`
  );

  const employees = rows.map((r) => ({
    empNo: r.empNo ?? r.empno,
    lastName: r.lastName ?? r.lastname,
    firstName: r.firstName ?? r.firstname,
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
    `SELECT empNo, lastName, firstName, hireDate, sepDate, status
     FROM EMPLOYEE
     ORDER BY lastName ASC, firstName ASC, empNo ASC`
  );

  const employees = rows.map((r) => ({
    empNo: r.empNo ?? r.empno,
    lastName: r.lastName ?? r.lastname,
    firstName: r.firstName ?? r.firstname,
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
  await assertReportRight(pool, requester, 'jobhistory.view');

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

function isValidDateString(val) {
  if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(val.trim())) return false;
  const d = new Date(`${val.trim()}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(val.trim());
}

function parseAnalyticsParams({ fromDate, toDate, topN } = {}) {
  if (fromDate !== undefined && fromDate !== null && typeof fromDate !== 'string') {
    const err = new Error('fromDate must be a string (YYYY-MM-DD)');
    err.status = 400;
    throw err;
  }
  if (toDate !== undefined && toDate !== null && typeof toDate !== 'string') {
    const err = new Error('toDate must be a string (YYYY-MM-DD)');
    err.status = 400;
    throw err;
  }

  const from = typeof fromDate === 'string' && fromDate.trim() ? fromDate.trim() : null;
  const to = typeof toDate === 'string' && toDate.trim() ? toDate.trim() : null;

  if (from !== null && (!isValidDateString(from) || from.startsWith('0000-'))) {
    const err = new Error('Invalid fromDate (expected YYYY-MM-DD)');
    err.status = 400;
    throw err;
  }
  if (to !== null && (!isValidDateString(to) || to.startsWith('0000-'))) {
    const err = new Error('Invalid toDate (expected YYYY-MM-DD)');
    err.status = 400;
    throw err;
  }
  if (from && to && from > to) {
    const err = new Error('fromDate must be less than or equal to toDate');
    err.status = 400;
    throw err;
  }

  let limit = 10;
  if (topN !== undefined && topN !== null && String(topN).trim() !== '') {
    if (typeof topN === 'boolean' || Array.isArray(topN) || !/^\d+$/.test(String(topN).trim())) {
      const err = new Error('topN must be an integer between 1 and 100');
      err.status = 400;
      throw err;
    }
    const parsed = Number(String(topN).trim());
    if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 100) {
      const err = new Error('topN must be an integer between 1 and 100');
      err.status = 400;
      throw err;
    }
    limit = parsed;
  }

  return { fromDate: from, toDate: to, topN: limit };
}

function buildDateRangeFilter(fromDate, toDate, params) {
  const clauses = ["s.status = 'Active'", "sd.status = 'Active'"];
  if (fromDate) {
    params.push(fromDate);
    clauses.push(`s.salesDate >= $${params.length}`);
  }
  if (toDate) {
    params.push(toDate);
    clauses.push(`s.salesDate < ($${params.length}::date + INTERVAL '1 day')`);
  }
  return clauses.join(' AND ');
}

async function getUnfilteredGrandTotal(pool, fromDate, toDate) {
  const params = [];
  const where = buildDateRangeFilter(fromDate, toDate, params);
  const { rows } = await pool.query(
    `SELECT ROUND(COALESCE(SUM(sd.quantity * COALESCE((
       SELECT ph.unitPrice FROM PRICEHIST ph
       WHERE ph.prodCode = sd.prodCode AND ph.status = 'Active' AND ph.effDate <= s.salesDate
       ORDER BY ph.effDate DESC LIMIT 1
     ), 0)), 0), 2) AS grandTotalSales
     FROM SALES s
     JOIN SALESDETAIL sd ON sd.transNo = s.transNo
     WHERE ${where}`,
    params
  );
  return Number(rows[0]?.grandTotalSales ?? rows[0]?.grandtotalsales ?? 0);
}

/**
 * GET /api/reports/top-customers (§3.7 Figure 28, S4-DEV-05)
 */
async function getTopCustomersReport({ requester, fromDate, toDate, topN } = {}) {
  const pool = dbPool.getPool();
  await assertReportRight(pool, requester, 'report.top_customers');
  const filters = parseAnalyticsParams({ fromDate, toDate, topN });

  const params = [];
  const where = buildDateRangeFilter(filters.fromDate, filters.toDate, params);
  params.push(filters.topN);
  const limitIdx = params.length;

  const { rows } = await pool.query(
    `SELECT COALESCE(s.custNo, 'Unassigned') AS custNo,
            COALESCE(c.custName, 'Unassigned') AS custName,
            COUNT(DISTINCT s.transNo) AS transactionCount,
            ROUND(COALESCE(SUM(sd.quantity * COALESCE((
              SELECT ph.unitPrice FROM PRICEHIST ph
              WHERE ph.prodCode = sd.prodCode AND ph.status = 'Active' AND ph.effDate <= s.salesDate
              ORDER BY ph.effDate DESC LIMIT 1
            ), 0)), 0), 2) AS totalSales
     FROM SALES s
     LEFT JOIN CUSTOMER c ON c.custNo = s.custNo
     JOIN SALESDETAIL sd ON sd.transNo = s.transNo
     WHERE ${where}
     GROUP BY COALESCE(s.custNo, 'Unassigned'), COALESCE(c.custName, 'Unassigned')
     ORDER BY totalSales DESC, custNo ASC
     LIMIT $${limitIdx}`,
    params
  );

  const items = rows.map((r) => ({
    custNo: r.custNo ?? r.custno,
    custName: r.custName ?? r.custname ?? null,
    transactionCount: Number(r.transactionCount ?? r.transactioncount ?? 0),
    totalSales: Number(r.totalSales ?? r.totalsales ?? 0),
  }));

  const grandTotalSales = await getUnfilteredGrandTotal(pool, filters.fromDate, filters.toDate);

  return {
    reportTitle: 'Top Customers Report',
    generatedAt: new Date().toISOString(),
    filters,
    rows: items,
    total: items.length,
    grandTotalSales,
  };
}

/**
 * GET /api/reports/top-products (§3.7 Figure 30, S4-DEV-05)
 */
async function getTopProductsReport({ requester, fromDate, toDate, topN } = {}) {
  const pool = dbPool.getPool();
  await assertReportRight(pool, requester, 'report.top_products');
  const filters = parseAnalyticsParams({ fromDate, toDate, topN });

  const params = [];
  const where = buildDateRangeFilter(filters.fromDate, filters.toDate, params);
  params.push(filters.topN);
  const limitIdx = params.length;

  const { rows } = await pool.query(
    `SELECT p.prodCode, p.description, p.unit,
            COALESCE(SUM(sd.quantity), 0) AS totalQuantity,
            ROUND(COALESCE(SUM(sd.quantity * COALESCE((
              SELECT ph.unitPrice FROM PRICEHIST ph
              WHERE ph.prodCode = sd.prodCode AND ph.status = 'Active' AND ph.effDate <= s.salesDate
              ORDER BY ph.effDate DESC LIMIT 1
            ), 0)), 0), 2) AS totalSales
     FROM SALES s
     JOIN SALESDETAIL sd ON sd.transNo = s.transNo
     JOIN PRODUCT p ON p.prodCode = sd.prodCode
     WHERE ${where}
     GROUP BY p.prodCode, p.description, p.unit
     ORDER BY totalSales DESC, p.prodCode ASC
     LIMIT $${limitIdx}`,
    params
  );

  const items = rows.map((r) => ({
    prodCode: r.prodCode ?? r.prodcode,
    description: r.description ?? null,
    unit: r.unit ?? null,
    totalQuantity: Number(r.totalQuantity ?? r.totalquantity ?? 0),
    totalSales: Number(r.totalSales ?? r.totalsales ?? 0),
  }));

  const grandTotalSales = await getUnfilteredGrandTotal(pool, filters.fromDate, filters.toDate);

  return {
    reportTitle: 'Top Products Report',
    generatedAt: new Date().toISOString(),
    filters,
    rows: items,
    total: items.length,
    grandTotalSales,
  };
}

/**
 * GET /api/reports/top-sales (§3.7 Figure 34, S4-DEV-05)
 */
async function getTopSalesReport({ requester, fromDate, toDate, topN } = {}) {
  const pool = dbPool.getPool();
  await assertReportRight(pool, requester, 'report.top_sales');
  const filters = parseAnalyticsParams({ fromDate, toDate, topN });

  const params = [];
  const where = buildDateRangeFilter(filters.fromDate, filters.toDate, params);
  params.push(filters.topN);
  const limitIdx = params.length;

  const { rows } = await pool.query(
    `SELECT s.transNo, s.salesDate, s.custNo, c.custName,
            ROUND(COALESCE(SUM(sd.quantity * COALESCE((
              SELECT ph.unitPrice FROM PRICEHIST ph
              WHERE ph.prodCode = sd.prodCode AND ph.status = 'Active' AND ph.effDate <= s.salesDate
              ORDER BY ph.effDate DESC LIMIT 1
            ), 0)), 0), 2) AS totalAmount
     FROM SALES s
     LEFT JOIN CUSTOMER c ON c.custNo = s.custNo
     JOIN SALESDETAIL sd ON sd.transNo = s.transNo
     WHERE ${where}
     GROUP BY s.transNo, s.salesDate, s.custNo, c.custName
     ORDER BY totalAmount DESC, s.transNo ASC
     LIMIT $${limitIdx}`,
    params
  );

  const items = rows.map((r) => ({
    transNo: r.transNo ?? r.transno,
    salesDate: r.salesDate ?? r.salesdate,
    custNo: r.custNo ?? r.custno,
    custName: r.custName ?? r.custname ?? null,
    totalAmount: Number(r.totalAmount ?? r.totalamount ?? 0),
  }));

  const grandTotalSales = await getUnfilteredGrandTotal(pool, filters.fromDate, filters.toDate);

  return {
    reportTitle: 'Top Sales Report',
    generatedAt: new Date().toISOString(),
    filters,
    rows: items,
    total: items.length,
    grandTotalSales,
  };
}

module.exports = {
  assertReportRight,
  getProductMasterReport,
  getActiveEmployeesReport,
  getAllEmployeesReport,
  getEmployeeJobHistoryReport,
  getTopCustomersReport,
  getTopProductsReport,
  getTopSalesReport,
};
