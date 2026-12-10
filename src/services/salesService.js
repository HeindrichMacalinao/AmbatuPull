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

    const totalVal = r.status === 'Inactive' ? 0 : Number(r.totalAmount ?? r.totalamount ?? 0);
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

/**
 * GET /api/sales/:transNo/details (§3.6 Figures 25, 26, §2.5, S4-DEV-02).
 */
async function listSaleDetails({ transNo, requester, status } = {}) {
  const pool = dbPool.getPool();
  await assertSalesRight(pool, requester, 'saledetail.view');

  const trimmedTrans = typeof transNo === 'string' ? transNo.trim() : '';
  if (!trimmedTrans) {
    const err = new Error('Transaction number is required');
    err.status = 400;
    throw err;
  }

  const saleRes = await pool.query('SELECT transNo, salesDate, status FROM SALES WHERE transNo = $1', [
    trimmedTrans,
  ]);
  if (saleRes.rows.length === 0) {
    const err = new Error('Sale transaction not found');
    err.status = 404;
    throw err;
  }

  const isStandardUser = requester.role === 'User';
  if (isStandardUser && saleRes.rows[0].status === 'Inactive') {
    const err = new Error('Sale transaction not found');
    err.status = 404;
    throw err;
  }

  const salesDate = saleRes.rows[0].salesDate ?? saleRes.rows[0].salesdate;

  let query = `
    SELECT sd.transNo, sd.prodCode, p.description, sd.quantity, sd.status, sd.stamp,
           COALESCE((
             SELECT ph.unitPrice
             FROM PRICEHIST ph
             WHERE ph.prodCode = sd.prodCode
               AND ph.status = 'Active'
               AND ph.effDate <= $2
             ORDER BY ph.effDate DESC
             LIMIT 1
           ), 0) AS unitPrice
    FROM SALESDETAIL sd
    LEFT JOIN PRODUCT p ON p.prodCode = sd.prodCode
    WHERE sd.transNo = $1
  `;

  if (isStandardUser) {
    query += " AND sd.status = 'Active'";
  } else {
    const normalizedStatus = String(status || '').trim().toLowerCase();
    if (normalizedStatus === 'inactive') {
      query += " AND sd.status = 'Inactive'";
    } else if (normalizedStatus !== 'all') {
      query += " AND sd.status = 'Active'";
    }
  }

  query += ' ORDER BY sd.prodCode ASC';

  const { rows } = await pool.query(query, [trimmedTrans, salesDate]);

  let totalAmount = 0;
  const details = rows.map((r) => {
    const qty = Number(r.quantity ?? 0);
    const unitPrice = Number(r.unitPrice ?? r.unitprice ?? 0);
    const lineTotal = Math.round(qty * unitPrice * 100) / 100;
    if (r.status === 'Active' || isStandardUser) {
      totalAmount = Math.round((totalAmount + lineTotal) * 100) / 100;
    }

    const base = {
      transNo: r.transNo ?? r.transno,
      prodCode: r.prodCode ?? r.prodcode,
      description: r.description ?? null,
      quantity: qty,
      unitPrice,
      lineTotal,
    };

    if (isStandardUser) return base;
    return { ...base, status: r.status, stamp: r.stamp };
  });

  return {
    transNo: trimmedTrans,
    salesDate,
    details,
    total: details.length,
    totalAmount,
  };
}

/**
 * POST /api/sales/:transNo/details (Add Sale Line Item) (S4-DEV-02).
 */
async function addSaleDetail({ transNo, data = {}, requester } = {}) {
  const pool = dbPool.getPool();
  await assertSalesRight(pool, requester, 'saledetail.add');

  const trimmedTrans = typeof transNo === 'string' ? transNo.trim() : '';
  const prodCode = typeof data.prodCode === 'string' ? data.prodCode.trim() : '';
  const quantity = Number(data.quantity);

  if (!trimmedTrans || !prodCode) {
    const err = new Error('transNo and prodCode are required');
    err.status = 400;
    throw err;
  }

  if (!Number.isInteger(quantity) || quantity <= 0) {
    const err = new Error('quantity must be a positive integer');
    err.status = 400;
    throw err;
  }

  const saleRes = await pool.query('SELECT transNo, salesDate, status FROM SALES WHERE transNo = $1', [
    trimmedTrans,
  ]);
  if (saleRes.rows.length === 0) {
    const err = new Error('Sale transaction not found');
    err.status = 404;
    throw err;
  }

  if (saleRes.rows[0].status === 'Inactive') {
    const err = new Error('Cannot add line items to an inactive sale');
    err.status = 400;
    throw err;
  }

  const salesDate = saleRes.rows[0].salesDate ?? saleRes.rows[0].salesdate;

  const prodRes = await pool.query('SELECT prodCode, description, status FROM PRODUCT WHERE prodCode = $1', [
    prodCode,
  ]);
  if (prodRes.rows.length === 0 || prodRes.rows[0].status !== 'Active') {
    const err = new Error(`Active product '${prodCode}' not found`);
    err.status = 400;
    throw err;
  }

  const dupRes = await pool.query(
    'SELECT 1 FROM SALESDETAIL WHERE transNo = $1 AND prodCode = $2',
    [trimmedTrans, prodCode]
  );
  if (dupRes.rows.length > 0) {
    const err = new Error(`Product '${prodCode}' already exists on transaction '${trimmedTrans}'`);
    err.status = 409;
    throw err;
  }

  const priceRes = await pool.query(
    `SELECT unitPrice FROM PRICEHIST
     WHERE prodCode = $1 AND status = 'Active' AND effDate <= $2
     ORDER BY effDate DESC LIMIT 1`,
    [prodCode, salesDate]
  );
  if (priceRes.rows.length === 0) {
    const err = new Error(`No active price found for product '${prodCode}' as of ${salesDate}`);
    err.status = 400;
    throw err;
  }
  const unitPrice = Number(priceRes.rows[0].unitPrice ?? priceRes.rows[0].unitprice ?? 0);
  const lineTotal = Math.round(quantity * unitPrice * 100) / 100;
  const stamp = formatAuditStamp('CREATED', requester);

  await pool.query(
    `INSERT INTO SALESDETAIL (transNo, prodCode, quantity, status, stamp)
     VALUES ($1, $2, $3, 'Active', $4)`,
    [trimmedTrans, prodCode, quantity, stamp]
  );

  try {
    await pool.query(
      `INSERT INTO audit_log (performedBy, action, tableName, recordId, details, timestamp)
       VALUES ($1, 'CREATED', 'SALESDETAIL', $2, $3, CURRENT_TIMESTAMP)`,
      [
        requester.email || requester.username || requester.role || 'system',
        `${trimmedTrans}|${prodCode}`,
        JSON.stringify({ transNo: trimmedTrans, prodCode, quantity, unitPrice, lineTotal, status: 'Active' }),
      ]
    );
  } catch {
    // Non-fatal
  }

  return {
    transNo: trimmedTrans,
    prodCode,
    description: prodRes.rows[0].description ?? null,
    quantity,
    unitPrice,
    lineTotal,
    status: 'Active',
    stamp,
  };
}

/**
 * PUT /api/sales/:transNo/details/:prodCode (Edit Sale Line Item Quantity) (S4-DEV-02).
 */
async function updateSaleDetail({ transNo, prodCode, data = {}, requester } = {}) {
  const pool = dbPool.getPool();
  await assertSalesRight(pool, requester, 'saledetail.edit');

  const trimmedTrans = typeof transNo === 'string' ? transNo.trim() : '';
  const trimmedProd = typeof prodCode === 'string' ? prodCode.trim() : '';
  const quantity = Number(data.quantity);

  if (!trimmedTrans || !trimmedProd || !Number.isInteger(quantity) || quantity <= 0) {
    const err = new Error('Valid transNo, prodCode, and positive integer quantity are required');
    err.status = 400;
    throw err;
  }

  const saleRes = await pool.query('SELECT transNo, salesDate, status FROM SALES WHERE transNo = $1', [
    trimmedTrans,
  ]);
  if (saleRes.rows.length === 0) {
    const err = new Error('Sale transaction not found');
    err.status = 404;
    throw err;
  }
  if (saleRes.rows[0].status === 'Inactive') {
    const err = new Error('Cannot edit line items of an inactive sale');
    err.status = 400;
    throw err;
  }

  const existingRes = await pool.query(
    'SELECT * FROM SALESDETAIL WHERE transNo = $1 AND prodCode = $2',
    [trimmedTrans, trimmedProd]
  );
  if (existingRes.rows.length === 0) {
    const err = new Error('Sale line item not found');
    err.status = 404;
    throw err;
  }

  const existing = existingRes.rows[0];
  if (existing.status === 'Inactive') {
    const err = new Error('Cannot edit an inactive sale line item');
    err.status = 400;
    throw err;
  }
  const stamp = formatAuditStamp('EDITED', requester);

  await pool.query(
    `UPDATE SALESDETAIL SET quantity = $1, stamp = $2 WHERE transNo = $3 AND prodCode = $4`,
    [quantity, stamp, trimmedTrans, trimmedProd]
  );

  try {
    await pool.query(
      `INSERT INTO audit_log (performedBy, action, tableName, recordId, details, timestamp)
       VALUES ($1, 'EDITED', 'SALESDETAIL', $2, $3, CURRENT_TIMESTAMP)`,
      [
        requester.email || requester.username || requester.role || 'system',
        `${trimmedTrans}|${trimmedProd}`,
        JSON.stringify({ before: { quantity: existing.quantity }, after: { quantity } }),
      ]
    );
  } catch {
    // Non-fatal
  }

  return {
    transNo: trimmedTrans,
    prodCode: trimmedProd,
    quantity,
    status: existing.status,
    stamp,
  };
}

/**
 * DELETE /api/sales/:transNo/details/:prodCode (Soft Delete Sale Line Item) (S4-DEV-02).
 */
async function softDeleteSaleDetail({ transNo, prodCode, requester } = {}) {
  const pool = dbPool.getPool();
  await assertSalesRight(pool, requester, 'saledetail.delete');

  const trimmedTrans = typeof transNo === 'string' ? transNo.trim() : '';
  const trimmedProd = typeof prodCode === 'string' ? prodCode.trim() : '';

  const saleRes = await pool.query('SELECT transNo, salesDate, status FROM SALES WHERE transNo = $1', [
    trimmedTrans,
  ]);
  if (saleRes.rows.length === 0) {
    const err = new Error('Sale transaction not found');
    err.status = 404;
    throw err;
  }
  if (saleRes.rows[0].status === 'Inactive') {
    const err = new Error('Cannot edit line items of an inactive sale');
    err.status = 400;
    throw err;
  }

  const existingRes = await pool.query(
    'SELECT * FROM SALESDETAIL WHERE transNo = $1 AND prodCode = $2',
    [trimmedTrans, trimmedProd]
  );
  if (existingRes.rows.length === 0) {
    const err = new Error('Sale line item not found');
    err.status = 404;
    throw err;
  }

  const existing = existingRes.rows[0];
  if (existing.status === 'Inactive') {
    const err = new Error('Cannot edit an inactive sale line item');
    err.status = 400;
    throw err;
  }
  if (existing.status === 'Inactive') {
    const err = new Error('Sale line item is already inactive');
    err.status = 400;
    throw err;
  }

  const stamp = formatAuditStamp('DELETED', requester);

  await pool.query(
    `UPDATE SALESDETAIL SET status = 'Inactive', stamp = $1 WHERE transNo = $2 AND prodCode = $3`,
    [stamp, trimmedTrans, trimmedProd]
  );

  try {
    await pool.query(
      `INSERT INTO audit_log (performedBy, action, tableName, recordId, details, timestamp)
       VALUES ($1, 'DELETED', 'SALESDETAIL', $2, $3, CURRENT_TIMESTAMP)`,
      [
        requester.email || requester.username || requester.role || 'system',
        `${trimmedTrans}|${trimmedProd}`,
        JSON.stringify({ before: { status: existing.status }, after: { status: 'Inactive' } }),
      ]
    );
  } catch {
    // Non-fatal
  }

  return {
    transNo: trimmedTrans,
    prodCode: trimmedProd,
    status: 'Inactive',
    stamp,
  };
}

/**
 * Helper to compute totalAmount, totalPaid, and remainingBalance for a sale transaction.
 */
async function getSaleBalanceSummary(pool, transNo, salesDate) {
  const totalRes = await pool.query(
    `SELECT ROUND(COALESCE((
       SELECT SUM(sd.quantity * COALESCE((
         SELECT ph.unitPrice
         FROM PRICEHIST ph
         WHERE ph.prodCode = sd.prodCode
           AND ph.status = 'Active'
           AND ph.effDate <= $2
         ORDER BY ph.effDate DESC
         LIMIT 1
       ), 0))
       FROM SALESDETAIL sd
       WHERE sd.transNo = $1 AND sd.status = 'Active'
     ), 0), 2) AS totalAmount`,
    [transNo, salesDate]
  );

  const paidRes = await pool.query(
    `SELECT ROUND(COALESCE(SUM(amount), 0), 2) AS totalPaid
     FROM PAYMENT
     WHERE transNo = $1 AND status = 'Active'`,
    [transNo]
  );

  const totalAmount = Number(totalRes.rows[0]?.totalAmount ?? totalRes.rows[0]?.totalamount ?? 0);
  const totalPaid = Number(paidRes.rows[0]?.totalPaid ?? paidRes.rows[0]?.totalpaid ?? 0);
  const remainingBalance = Math.round((totalAmount - totalPaid) * 100) / 100;

  return { totalAmount, totalPaid, remainingBalance };
}

/**
 * GET /api/sales/:transNo/payments (S4-DEV-03).
 */
async function listSalePayments({ transNo, requester, status } = {}) {
  const pool = dbPool.getPool();
  await assertSalesAccess(pool, requester);

  const trimmedTrans = typeof transNo === 'string' ? transNo.trim() : '';
  if (!trimmedTrans) {
    const err = new Error('Transaction number is required');
    err.status = 400;
    throw err;
  }

  const saleRes = await pool.query('SELECT transNo, salesDate, status FROM SALES WHERE transNo = $1', [
    trimmedTrans,
  ]);
  if (saleRes.rows.length === 0) {
    const err = new Error('Sale transaction not found');
    err.status = 404;
    throw err;
  }

  const isStandardUser = requester.role === 'User';
  if (isStandardUser && saleRes.rows[0].status === 'Inactive') {
    const err = new Error('Sale transaction not found');
    err.status = 404;
    throw err;
  }

  const salesDate = saleRes.rows[0].salesDate ?? saleRes.rows[0].salesdate;

  let query = 'SELECT ORNo, payDate, amount, transNo, status, stamp FROM PAYMENT WHERE transNo = $1';
  if (isStandardUser) {
    query += " AND status = 'Active'";
  } else {
    const normalizedStatus = String(status || '').trim().toLowerCase();
    if (normalizedStatus === 'inactive') {
      query += " AND status = 'Inactive'";
    } else if (normalizedStatus !== 'all') {
      query += " AND status = 'Active'";
    }
  }
  query += ' ORDER BY payDate DESC, ORNo DESC';

  const { rows } = await pool.query(query, [trimmedTrans]);
  const payments = rows.map((r) => {
    const base = {
      ORNo: r.ORNo ?? r.orno,
      payDate: r.payDate ?? r.paydate,
      amount: Number(r.amount ?? 0),
      transNo: r.transNo ?? r.transno,
    };
    if (isStandardUser) return base;
    return { ...base, status: r.status, stamp: r.stamp };
  });

  const balance = await getSaleBalanceSummary(pool, trimmedTrans, salesDate);

  return {
    transNo: trimmedTrans,
    payments,
    total: payments.length,
    ...balance,
  };
}

/**
 * POST /api/payments (Record Payment) (§2.2, §4.2, S4-DEV-03).
 */
async function recordPayment({ data = {}, requester } = {}) {
  const pool = dbPool.getPool();
  await assertSalesRight(pool, requester, 'sale.add');

  const ORNo = typeof data.ORNo === 'string' ? data.ORNo.trim() : '';
  const transNo = typeof data.transNo === 'string' ? data.transNo.trim() : '';
  const payDate = typeof data.payDate === 'string' ? data.payDate.trim() : '';
  const rawAmount = typeof data.amount === 'boolean' ? NaN : Number(data.amount);
  const amount = Number.isFinite(rawAmount) ? Math.round(rawAmount * 100) / 100 : NaN;

  if (!ORNo || ORNo.length > 10) {
    const err = new Error('Valid ORNo (<= 10 chars) is required');
    err.status = 400;
    throw err;
  }

  if (!transNo || !isValidDateString(payDate)) {
    const err = new Error('transNo and valid payDate (YYYY-MM-DD) are required');
    err.status = 400;
    throw err;
  }

  if (!Number.isFinite(amount) || amount <= 0) {
    const err = new Error('Payment amount must be a positive number (at least 0.01)');
    err.status = 400;
    throw err;
  }

  const saleRes = await pool.query('SELECT transNo, salesDate, status FROM SALES WHERE transNo = $1', [
    transNo,
  ]);
  if (saleRes.rows.length === 0) {
    const err = new Error('Sale transaction not found');
    err.status = 404;
    throw err;
  }

  if (saleRes.rows[0].status === 'Inactive') {
    const err = new Error('Cannot record payment for an inactive sale');
    err.status = 400;
    throw err;
  }

  const dupRes = await pool.query('SELECT 1 FROM PAYMENT WHERE ORNo = $1', [ORNo]);
  if (dupRes.rows.length > 0) {
    const err = new Error(`Payment with ORNo '${ORNo}' already exists`);
    err.status = 409;
    throw err;
  }

  const salesDate = saleRes.rows[0].salesDate ?? saleRes.rows[0].salesdate;
  const { totalAmount, totalPaid, remainingBalance } = await getSaleBalanceSummary(pool, transNo, salesDate);

  if (Math.round(amount * 100) > Math.round(remainingBalance * 100)) {
    const err = new Error(
      `Payment amount (${amount}) exceeds remaining balance (${remainingBalance})`
    );
    err.status = 400;
    throw err;
  }

  const stamp = formatAuditStamp('CREATED', requester);

  await pool.query(
    `INSERT INTO PAYMENT (ORNo, payDate, amount, transNo, status, stamp)
     VALUES ($1, $2, $3, $4, 'Active', $5)`,
    [ORNo, payDate, amount, transNo, stamp]
  );

  try {
    await pool.query(
      `INSERT INTO audit_log (performedBy, action, tableName, recordId, details, timestamp)
       VALUES ($1, 'CREATED', 'PAYMENT', $2, $3, CURRENT_TIMESTAMP)`,
      [
        requester.email || requester.username || requester.role || 'system',
        ORNo,
        JSON.stringify({ ORNo, transNo, payDate, amount, status: 'Active' }),
      ]
    );
  } catch {
    // Non-fatal
  }

  return {
    ORNo,
    payDate,
    amount,
    transNo,
    status: 'Active',
    stamp,
    totalAmount,
    totalPaid: Math.round((totalPaid + amount) * 100) / 100,
    remainingBalance: Math.round((remainingBalance - amount) * 100) / 100,
  };
}

/**
 * GET /api/sales/:transNo/balance (§2.2, §4.2, S4-DEV-06)
 */
async function getTransactionBalance({ transNo, requester } = {}) {
  const pool = dbPool.getPool();
  await assertSalesAccess(pool, requester);

  const trimmedTrans = typeof transNo === 'string' ? transNo.trim() : '';
  if (!trimmedTrans) {
    const err = new Error('Transaction number is required');
    err.status = 400;
    throw err;
  }

  const saleRes = await pool.query('SELECT transNo, salesDate, status FROM SALES WHERE transNo = $1', [
    trimmedTrans,
  ]);
  if (saleRes.rows.length === 0) {
    const err = new Error('Sale transaction not found');
    err.status = 404;
    throw err;
  }

  if (requester.role === 'User' && saleRes.rows[0].status === 'Inactive') {
    const err = new Error('Sale transaction not found');
    err.status = 404;
    throw err;
  }

  const salesDate = saleRes.rows[0].salesDate ?? saleRes.rows[0].salesdate;
  const { totalAmount, totalPaid, remainingBalance } = await getSaleBalanceSummary(
    pool,
    trimmedTrans,
    salesDate
  );

  return {
    transNo: trimmedTrans,
    salesDate,
    totalAmount,
    paidAmount: totalPaid,
    balance: remainingBalance,
  };
}

/**
 * GET /api/customers/:custNo/balance (§2.2, §4.2, S4-DEV-06)
 */
async function getCustomerBalance({ custNo, requester } = {}) {
  const pool = dbPool.getPool();
  await assertSalesAccess(pool, requester);

  const trimmedCust = typeof custNo === 'string' ? custNo.trim() : '';
  if (!trimmedCust) {
    const err = new Error('Customer number is required');
    err.status = 400;
    throw err;
  }

  const custRes = await pool.query('SELECT custNo, custName, status FROM CUSTOMER WHERE custNo = $1', [
    trimmedCust,
  ]);
  if (custRes.rows.length === 0) {
    const err = new Error('Customer not found');
    err.status = 404;
    throw err;
  }

  if (requester.role === 'User' && custRes.rows[0].status === 'Inactive') {
    const err = new Error('Customer not found');
    err.status = 404;
    throw err;
  }

  const totalRes = await pool.query(
    `SELECT ROUND(COALESCE(SUM(sd.quantity * COALESCE((
       SELECT ph.unitPrice FROM PRICEHIST ph
       WHERE ph.prodCode = sd.prodCode AND ph.status = 'Active' AND ph.effDate <= s.salesDate
       ORDER BY ph.effDate DESC LIMIT 1
     ), 0)), 0), 2) AS totalAmount
     FROM SALES s
     JOIN SALESDETAIL sd ON sd.transNo = s.transNo
     WHERE s.custNo = $1 AND s.status = 'Active' AND sd.status = 'Active'`,
    [trimmedCust]
  );

  const paidRes = await pool.query(
    `SELECT ROUND(COALESCE(SUM(p.amount), 0), 2) AS paidAmount
     FROM PAYMENT p
     JOIN SALES s ON s.transNo = p.transNo
     WHERE s.custNo = $1 AND s.status = 'Active' AND p.status = 'Active'`,
    [trimmedCust]
  );

  const totalAmount = Number(totalRes.rows[0]?.totalAmount ?? totalRes.rows[0]?.totalamount ?? 0);
  const paidAmount = Number(paidRes.rows[0]?.paidAmount ?? paidRes.rows[0]?.paidamount ?? 0);
  const balance = Math.round((totalAmount - paidAmount) * 100) / 100;

  return {
    custNo: trimmedCust,
    custName: custRes.rows[0].custName ?? custRes.rows[0].custname ?? null,
    totalAmount,
    paidAmount,
    balance,
  };
}

/**
 * DELETE /api/sales/:transNo (Soft Delete Sale) (§3.6 Figure 23, §2.3, S4-DEV-07)
 */
async function softDeleteSale({ transNo, requester } = {}) {
  const pool = dbPool.getPool();
  await assertSalesRight(pool, requester, 'sale.delete');

  const trimmedTrans = typeof transNo === 'string' ? transNo.trim() : '';
  if (!trimmedTrans) {
    const err = new Error('Transaction number is required');
    err.status = 400;
    throw err;
  }

  const existingRes = await pool.query('SELECT * FROM SALES WHERE transNo = $1', [trimmedTrans]);
  if (existingRes.rows.length === 0) {
    const err = new Error('Sale transaction not found');
    err.status = 404;
    throw err;
  }

  const existing = existingRes.rows[0];
  if (existing.status === 'Inactive') {
    const err = new Error('Sale transaction is already inactive');
    err.status = 400;
    throw err;
  }

  const stamp = formatAuditStamp('DELETED', requester);

  await pool.query(
    `UPDATE SALES SET status = 'Inactive', stamp = $1 WHERE transNo = $2`,
    [stamp, trimmedTrans]
  );

  try {
    await pool.query(
      `INSERT INTO audit_log (performedBy, action, tableName, recordId, details, timestamp)
       VALUES ($1, 'DELETED', 'SALES', $2, $3, CURRENT_TIMESTAMP)`,
      [
        requester.email || requester.username || requester.role || 'system',
        trimmedTrans,
        JSON.stringify({ before: { status: existing.status }, after: { status: 'Inactive' } }),
      ]
    );
  } catch {
    // Non-fatal
  }

  return {
    transNo: trimmedTrans,
    status: 'Inactive',
    total: 0,
    totalAmount: 0,
    stamp,
  };
}

/**
 * POST / PUT /api/sales/:transNo/restore (Admin only) (S4-DEV-07)
 */
async function restoreSale({ transNo, requester } = {}) {
  const pool = dbPool.getPool();

  if (!requester || !requester.role) {
    const err = new Error('Unauthorized: authentication required');
    err.status = 401;
    throw err;
  }

  if (requester.role !== 'Admin' && requester.role !== 'Superadmin') {
    const err = new Error('Forbidden: only Admin or Superadmin can restore sales');
    err.status = 403;
    throw err;
  }

  const trimmedTrans = typeof transNo === 'string' ? transNo.trim() : '';
  if (!trimmedTrans) {
    const err = new Error('Transaction number is required');
    err.status = 400;
    throw err;
  }

  const existingRes = await pool.query('SELECT * FROM SALES WHERE transNo = $1', [trimmedTrans]);
  if (existingRes.rows.length === 0) {
    const err = new Error('Sale transaction not found');
    err.status = 404;
    throw err;
  }

  const existing = existingRes.rows[0];
  if (existing.status === 'Active') {
    const err = new Error('Sale transaction is already active');
    err.status = 400;
    throw err;
  }

  const stamp = formatAuditStamp('EDITED', requester);

  await pool.query(
    `UPDATE SALES SET status = 'Active', stamp = $1 WHERE transNo = $2`,
    [stamp, trimmedTrans]
  );

  try {
    await pool.query(
      `INSERT INTO audit_log (performedBy, action, tableName, recordId, details, timestamp)
       VALUES ($1, 'RESTORED', 'SALES', $2, $3, CURRENT_TIMESTAMP)`,
      [
        requester.email || requester.username || requester.role || 'system',
        trimmedTrans,
        JSON.stringify({ before: { status: existing.status }, after: { status: 'Active' } }),
      ]
    );
  } catch {
    // Non-fatal
  }

  return {
    transNo: trimmedTrans,
    status: 'Active',
    stamp,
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
  listSaleDetails,
  addSaleDetail,
  updateSaleDetail,
  softDeleteSaleDetail,
  listSalePayments,
  recordPayment,
  getTransactionBalance,
  getCustomerBalance,
  softDeleteSale,
  restoreSale,
};
