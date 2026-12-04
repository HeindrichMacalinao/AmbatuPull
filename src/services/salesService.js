'use strict';

const dbPool = require('../db/pool');
const { formatAuditStamp } = require('./hrService');

function isValidDateString(val) {
  if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(val.trim())) {
    return false;
  }
  const d = new Date(`${val.trim()}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(val.trim());
}

/**
 * Check if requester is authorized to access the Sales module (§4.2 & S4-DEV-01).
 */
async function assertSalesAccess(pool, requester) {
  if (!requester || !requester.role) {
    const err = new Error('Unauthorized: authentication required');
    err.status = 401;
    throw err;
  }

  if (requester.role === 'Superadmin' || requester.role === 'Admin') {
    return;
  }

  if (requester.rights && Array.isArray(requester.rights)) {
    const hasSalesRight = requester.rights.some(
      (r) =>
        typeof r === 'string' &&
        (r.startsWith('sale.') ||
          r.startsWith('saledetail.') ||
          r.startsWith('sales.') ||
          r.startsWith('payment.') ||
          r === 'sales' ||
          r === '*')
    );
    if (hasSalesRight) return;
  }

  const userId = requester.userId ?? requester.userid;
  const { rows } = await pool.query(
    `SELECT 1 FROM user_permission
     WHERE userId = $1
       AND status = 'Active'
       AND (
         rightCode LIKE 'sale.%'
         OR rightCode LIKE 'saledetail.%'
         OR rightCode LIKE 'sales.%'
         OR rightCode LIKE 'payment.%'
         OR rightCode = 'sales'
       )
     LIMIT 1`,
    [userId]
  );

  if (rows.length === 0) {
    const err = new Error('Forbidden: Sales module access required');
    err.status = 403;
    throw err;
  }
}

/**
 * Check if requester has a specific Sales right (§4.2 & §3.8).
 */
async function assertSalesRight(pool, requester, rightCode) {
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
 * Generate next immutable auto-numbered transaction ID (e.g. TR000001 -> TR000002).
 */
async function generateNextTransNo(pool) {
  const { rows } = await pool.query('SELECT transNo FROM SALES ORDER BY transNo DESC LIMIT 1');
  if (!rows || rows.length === 0) {
    return 'TR000001';
  }
  const latest = String(rows[0].transNo ?? rows[0].transno ?? '');
  const match = latest.match(/^([A-Za-z-]+?)(\d+)$/);
  if (!match) {
    return 'TR000001';
  }
  const prefix = match[1];
  const width = match[2].length;
  const nextNum = parseInt(match[2], 10) + 1;
  return `${prefix}${String(nextNum).padStart(width, '0')}`;
}

/**
 * GET /api/sales (§3.6, §1.2, S4-DEV-01).
 */
async function listSales({ requester, search, status } = {}) {
  const pool = dbPool.getPool();

  await assertSalesAccess(pool, requester);

  const isStandardUser = requester.role === 'User';

  let query = `
    SELECT s.transNo, s.salesDate, s.custNo, c.custName, s.empNo,
           e.firstName, e.lastName, s.status, s.stamp,
           ROUND(COALESCE((
             SELECT SUM(sd.quantity * COALESCE((
               SELECT ph.unitPrice
               FROM PRICEHIST ph
               WHERE ph.prodCode = sd.prodCode
                 AND ph.status = 'Active'
                 AND ph.effDate <= s.salesDate
               ORDER BY ph.effDate DESC
               LIMIT 1
             ), 0))
             FROM SALESDETAIL sd
             WHERE sd.transNo = s.transNo AND sd.status = 'Active'
           ), 0), 2) AS totalAmount
    FROM SALES s
    LEFT JOIN CUSTOMER c ON c.custNo = s.custNo
    LEFT JOIN EMPLOYEE e ON e.empNo = s.empNo
  `;

  const whereClauses = [];
  const params = [];

  if (isStandardUser) {
    whereClauses.push("s.status = 'Active'");
  } else {
    const normalizedStatus = String(status || '').trim().toLowerCase();
    if (normalizedStatus === 'inactive') {
      whereClauses.push("s.status = 'Inactive'");
    } else if (normalizedStatus !== 'all') {
      whereClauses.push("s.status = 'Active'");
    }
  }

  if (search && typeof search === 'string' && search.trim().length > 0) {
    params.push(`%${search.trim().toLowerCase()}%`);
    const pIdx = params.length;
    whereClauses.push(
      `(LOWER(s.transNo) LIKE $${pIdx} OR LOWER(COALESCE(c.custName, '')) LIKE $${pIdx} OR LOWER(COALESCE(e.firstName, '')) LIKE $${pIdx} OR LOWER(COALESCE(e.lastName, '')) LIKE $${pIdx})`
    );
  }

  if (whereClauses.length > 0) {
    query += ' WHERE ' + whereClauses.join(' AND ');
  }

  query += ' ORDER BY s.transNo DESC';

  const { rows } = await pool.query(query, params);

  const sales = rows.map((r) => {
    const firstName = r.firstName ?? r.firstname ?? '';
    const lastName = r.lastName ?? r.lastname ?? '';
    const empName = [firstName, lastName].filter(Boolean).join(' ').trim() || null;

    const totalVal = Number(r.totalAmount ?? r.totalamount ?? 0);
    const base = {
      transNo: r.transNo ?? r.transno,
      salesDate: r.salesDate ?? r.salesdate,
      custNo: r.custNo ?? r.custno,
      custName: r.custName ?? r.custname ?? null,
      empNo: r.empNo ?? r.empno,
      empName,
      employeeName: empName,
      total: totalVal,
      totalAmount: totalVal,
    };

    if (isStandardUser) return base;
    return { ...base, status: r.status, stamp: r.stamp };
  });

  if (isStandardUser) {
    return { sales, total: sales.length };
  }

  const countRes = await pool.query('SELECT status, COUNT(*) AS count FROM SALES GROUP BY status');
  let activeCount = 0;
  let inactiveCount = 0;
  for (const row of countRes.rows || []) {
    const cnt = Number(row.count ?? row.cnt ?? 0);
    if (row.status === 'Active') activeCount = cnt;
    else if (row.status === 'Inactive') inactiveCount = cnt;
  }

  return {
    sales,
    total: sales.length,
    counts: {
      active: activeCount,
      inactive: inactiveCount,
      all: activeCount + inactiveCount,
    },
  };
}

/**
 * POST /api/sales (Create Sale Header) (§3.6, §2.3, S4-DEV-01).
 */
async function createSale({ data = {}, requester } = {}) {
  const pool = dbPool.getPool();

  await assertSalesRight(pool, requester, 'sale.add');

  const salesDate = typeof data.salesDate === 'string' ? data.salesDate.trim() : '';
  const custNo = typeof data.custNo === 'string' ? data.custNo.trim() : '';
  const empNo = typeof data.empNo === 'string' ? data.empNo.trim() : '';

  if (!isValidDateString(salesDate)) {
    const err = new Error('Valid salesDate (YYYY-MM-DD) is required');
    err.status = 400;
    throw err;
  }

  if (!custNo || !empNo) {
    const err = new Error('custNo and empNo are required');
    err.status = 400;
    throw err;
  }

  const custRes = await pool.query("SELECT custNo, custName, status FROM CUSTOMER WHERE custNo = $1", [custNo]);
  if (custRes.rows.length === 0 || custRes.rows[0].status !== 'Active') {
    const err = new Error(`Active customer '${custNo}' not found`);
    err.status = 400;
    throw err;
  }

  const empRes = await pool.query("SELECT empNo, firstName, lastName, status FROM EMPLOYEE WHERE empNo = $1", [empNo]);
  if (empRes.rows.length === 0 || empRes.rows[0].status !== 'Active') {
    const err = new Error(`Active employee '${empNo}' not found`);
    err.status = 400;
    throw err;
  }

  const transNo = await generateNextTransNo(pool);
  const stamp = formatAuditStamp('CREATED', requester);

  await pool.query(
    `INSERT INTO SALES (transNo, salesDate, custNo, empNo, status, stamp)
     VALUES ($1, $2, $3, $4, 'Active', $5)`,
    [transNo, salesDate, custNo, empNo, stamp]
  );

  try {
    await pool.query(
      `INSERT INTO audit_log (performedBy, action, tableName, recordId, details, timestamp)
       VALUES ($1, 'CREATED', 'SALES', $2, $3, CURRENT_TIMESTAMP)`,
      [
        requester.email || requester.username || requester.role || 'system',
        transNo,
        JSON.stringify({ transNo, salesDate, custNo, empNo, status: 'Active' }),
      ]
    );
  } catch {
    // Non-fatal
  }

  return {
    transNo,
    salesDate,
    custNo,
    custName: custRes.rows[0].custName ?? custRes.rows[0].custname ?? null,
    empNo,
    status: 'Active',
    stamp,
  };
}

/**
 * GET /api/sales/dropdowns/customers
 */
async function getActiveCustomerDropdown({ requester } = {}) {
  const pool = dbPool.getPool();
  await assertSalesAccess(pool, requester);

  const { rows } = await pool.query(
    "SELECT custNo, custName, payTerms FROM CUSTOMER WHERE status = 'Active' ORDER BY custName ASC"
  );
  return {
    customers: rows.map((r) => ({
      custNo: r.custNo ?? r.custno,
      custName: r.custName ?? r.custname,
      payTerms: r.payTerms ?? r.payterms ?? null,
    })),
  };
}

/**
 * GET /api/sales/dropdowns/employees
 */
async function getActiveSalespersonDropdown({ requester } = {}) {
  const pool = dbPool.getPool();
  await assertSalesAccess(pool, requester);

  const { rows } = await pool.query(
    "SELECT empNo, firstName, lastName FROM EMPLOYEE WHERE status = 'Active' ORDER BY lastName ASC, firstName ASC"
  );
  return {
    employees: rows.map((r) => ({
      empNo: r.empNo ?? r.empno,
      firstName: r.firstName ?? r.firstname,
      lastName: r.lastName ?? r.lastname,
    })),
  };
}

module.exports = {
  assertSalesAccess,
  assertSalesRight,
  generateNextTransNo,
  listSales,
  createSale,
  getActiveCustomerDropdown,
  getActiveSalespersonDropdown,
};
