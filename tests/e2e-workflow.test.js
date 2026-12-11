'use strict';

const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const test = require('node:test');

const poolModule = require('../src/db/pool');
const { createApp } = require('../src/expressApp');

const userPassword = 'E2EUserPassword!234';
const superadminPassword = 'E2ESuperadminPassword!234';
const reportDate = '2026-12-10';

function createWorkflowPool(superadminHash) {
  const state = {
    users: new Map([
      [
        1,
        {
          userId: 1,
          firstName: 'Workflow',
          lastName: 'Superadmin',
          email: 'workflow.superadmin@example.invalid',
          passwordHash: superadminHash,
          role: 'Superadmin',
          isBlocked: 0,
          status: 'Active',
          stamp: 'CREATED e2e',
        },
      ],
    ]),
    rights: ['sale.add', 'saledetail.add', 'report.top_sales', 'report.top_customers'],
    userPermissions: [],
    customers: [
      { custNo: 'C-E2E', custName: 'Workflow Customer', status: 'Active', payTerms: 'Net 30' },
    ],
    employees: [
      { empNo: 'E-E2E', firstName: 'Eve', lastName: 'Seller', status: 'Active' },
    ],
    products: [
      { prodCode: 'P-E2E', description: 'Workflow Product', status: 'Active' },
    ],
    prices: [
      { prodCode: 'P-E2E', effDate: '2026-01-01', unitPrice: 10, status: 'Active' },
      { prodCode: 'P-E2E', effDate: '2026-12-01', unitPrice: 20, status: 'Active' },
    ],
    sales: [],
    details: [],
    payments: [],
    nextUserId: 2,
  };

  function queryResult(rows = []) {
    return { rows, rowCount: rows.length };
  }

  function activeDetails(sale) {
    return state.details.filter(
      (detail) => detail.transNo === sale.transNo && detail.status === 'Active'
    );
  }

  function getPrice(prodCode, salesDate) {
    const applicable = state.prices
      .filter(
        (price) =>
          price.prodCode === prodCode &&
          price.status === 'Active' &&
          price.effDate <= salesDate
      )
      .sort((a, b) => b.effDate.localeCompare(a.effDate));
    return applicable[0]?.unitPrice ?? 0;
  }

  function amountForSale(sale) {
    return Math.round(
      activeDetails(sale).reduce(
        (sum, detail) => sum + detail.quantity * getPrice(detail.prodCode, sale.salesDate),
        0
      ) * 100
    ) / 100;
  }

  function salesInRange(params) {
    const startDate = params[0] || '0000-01-01';
    const endDate = params[1] || '9999-12-31';
    const endExclusive = new Date(`${endDate}T00:00:00.000Z`);
    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
    const endBoundary = endExclusive.toISOString().slice(0, 10);
    return state.sales.filter(
      (sale) =>
        sale.status === 'Active' &&
        sale.salesDate >= startDate &&
        sale.salesDate < endBoundary &&
        activeDetails(sale).length > 0
    );
  }

  return {
    state,
    pool: {
      async query(sql, params = []) {
        const query = sql.replace(/\s+/g, ' ').trim();

        if (query.startsWith('SELECT 1 FROM app_user WHERE email = $1')) {
          return queryResult(
            [...state.users.values()]
              .filter((user) => user.email === params[0])
              .map(() => ({ 1: 1 }))
          );
        }
        if (query.startsWith('INSERT INTO app_user')) {
          const user = {
            userId: state.nextUserId++,
            firstName: params[0],
            lastName: params[1],
            email: params[2],
            passwordHash: params[3],
            role: 'User',
            isBlocked: 0,
            status: 'Active',
            stamp: params[4],
            createdAt: new Date().toISOString(),
          };
          state.users.set(user.userId, user);
          return queryResult([
            {
              userId: user.userId,
              firstName: user.firstName,
              lastName: user.lastName,
              email: user.email,
              role: user.role,
              isBlocked: user.isBlocked,
              status: user.status,
              stamp: user.stamp,
              createdAt: user.createdAt,
            },
          ]);
        }
        if (query.startsWith('SELECT * FROM app_user WHERE email = $1')) {
          const user = [...state.users.values()].find((row) => row.email === params[0]);
          return queryResult(user ? [{ ...user }] : []);
        }
        if (query.startsWith('SELECT * FROM app_user WHERE userId = $1')) {
          const user = state.users.get(Number(params[0]));
          return queryResult(user ? [{ ...user }] : []);
        }
        if (
          query.startsWith(
            "SELECT rightCode FROM user_permission WHERE userId = $1 AND status = 'Active'"
          )
        ) {
          return queryResult(
            state.userPermissions
              .filter(
                (permission) =>
                  permission.userId === Number(params[0]) && permission.status === 'Active'
              )
              .map(({ rightCode }) => ({ rightCode }))
          );
        }
        if (query.startsWith('SELECT 1 FROM user_permission')) {
          const userRights = state.userPermissions.filter(
            (permission) =>
              permission.userId === Number(params[0]) && permission.status === 'Active'
          );
          const hasExactRight = query.includes('rightCode = $2')
            ? userRights.some((permission) => permission.rightCode === params[1])
            : userRights.some((permission) => permission.rightCode.startsWith('sale.'));
          return queryResult(hasExactRight ? [{ 1: 1 }] : []);
        }
        if (query === 'SELECT rightCode FROM rights') {
          return queryResult(state.rights.map((rightCode) => ({ rightCode })));
        }
        if (query.startsWith('SELECT rightCode, status FROM user_permission WHERE userId = $1')) {
          return queryResult(
            state.userPermissions
              .filter((permission) => permission.userId === Number(params[0]))
              .map(({ rightCode, status }) => ({ rightCode, status }))
          );
        }
        if (query.startsWith('INSERT INTO user_permission')) {
          state.userPermissions.push({
            userId: Number(params[0]),
            rightCode: params[1],
            status: params[2],
            stamp: params[3],
          });
          return queryResult();
        }
        if (query.startsWith('UPDATE app_user SET stamp = $1 WHERE userId = $2')) {
          const user = state.users.get(Number(params[1]));
          if (user) user.stamp = params[0];
          return queryResult();
        }
        if (query.startsWith('INSERT INTO audit_log')) return queryResult();

        if (query.startsWith("SELECT custNo, custName, status FROM CUSTOMER WHERE custNo = $1")) {
          return queryResult(state.customers.filter((customer) => customer.custNo === params[0]));
        }
        if (query.startsWith('SELECT custNo, custName, payTerms FROM CUSTOMER WHERE status')) {
          return queryResult(state.customers.filter((customer) => customer.status === 'Active'));
        }
        if (query.startsWith('SELECT empNo, firstName, lastName, status FROM EMPLOYEE WHERE empNo = $1')) {
          return queryResult(state.employees.filter((employee) => employee.empNo === params[0]));
        }
        if (query.startsWith('SELECT empNo, firstName, lastName FROM EMPLOYEE WHERE status')) {
          return queryResult(state.employees.filter((employee) => employee.status === 'Active'));
        }
        if (query === 'SELECT transNo FROM SALES ORDER BY transNo DESC LIMIT 1') {
          const latest = [...state.sales].sort((a, b) => b.transNo.localeCompare(a.transNo))[0];
          return queryResult(latest ? [{ transNo: latest.transNo }] : []);
        }
        if (query.startsWith('INSERT INTO SALES (transNo, salesDate, custNo, empNo, status, stamp)')) {
          state.sales.push({
            transNo: params[0],
            salesDate: params[1],
            custNo: params[2],
            empNo: params[3],
            status: 'Active',
            stamp: params[4],
          });
          return queryResult();
        }
        if (query.startsWith('SELECT transNo, salesDate, status FROM SALES WHERE transNo = $1')) {
          return queryResult(state.sales.filter((sale) => sale.transNo === params[0]));
        }
        if (query.startsWith('SELECT prodCode, description, status FROM PRODUCT WHERE prodCode = $1')) {
          return queryResult(state.products.filter((product) => product.prodCode === params[0]));
        }
        if (query.startsWith('SELECT 1 FROM SALESDETAIL WHERE transNo = $1 AND prodCode = $2')) {
          const found = state.details.some(
            (detail) => detail.transNo === params[0] && detail.prodCode === params[1]
          );
          return queryResult(found ? [{ 1: 1 }] : []);
        }
        if (query.startsWith('SELECT unitPrice FROM PRICEHIST')) {
          const price = getPrice(params[0], params[1]);
          return queryResult(price ? [{ unitPrice: price }] : []);
        }
        if (query.startsWith('INSERT INTO SALESDETAIL')) {
          state.details.push({
            transNo: params[0],
            prodCode: params[1],
            quantity: Number(params[2]),
            status: 'Active',
            stamp: params[3],
          });
          return queryResult();
        }
        if (query.startsWith('SELECT 1 FROM PAYMENT WHERE ORNo = $1')) {
          const found = state.payments.some((payment) => payment.ORNo === params[0]);
          return queryResult(found ? [{ 1: 1 }] : []);
        }
        if (query.includes('AS totalAmount') && query.includes('WHERE sd.transNo = $1')) {
          const sale = state.sales.find((row) => row.transNo === params[0]);
          return queryResult([{ totalAmount: sale ? amountForSale(sale) : 0 }]);
        }
        if (query.includes('AS totalPaid') && query.includes('FROM PAYMENT')) {
          const totalPaid = state.payments
            .filter((payment) => payment.transNo === params[0] && payment.status === 'Active')
            .reduce((sum, payment) => sum + payment.amount, 0);
          return queryResult([{ totalPaid: Math.round(totalPaid * 100) / 100 }]);
        }
        if (query.startsWith('INSERT INTO PAYMENT')) {
          state.payments.push({
            ORNo: params[0],
            payDate: params[1],
            amount: Number(params[2]),
            transNo: params[3],
            status: 'Active',
            stamp: params[4],
          });
          return queryResult();
        }

        if (query.includes('AS grandTotalSales')) {
          const total = salesInRange(params).reduce((sum, sale) => sum + amountForSale(sale), 0);
          return queryResult([{ grandTotalSales: Math.round(total * 100) / 100 }]);
        }
        if (query.includes('GROUP BY COALESCE(s.custNo')) {
          const customerTotals = new Map();
          for (const sale of salesInRange(params)) {
            const customer = state.customers.find((row) => row.custNo === sale.custNo);
            const previous = customerTotals.get(sale.custNo) || {
              custNo: sale.custNo,
              custName: customer?.custName ?? 'Unassigned',
              transactionCount: 0,
              totalSales: 0,
            };
            previous.transactionCount += 1;
            previous.totalSales += amountForSale(sale);
            customerTotals.set(sale.custNo, previous);
          }
          const limit = Number(params[params.length - 1]);
          return queryResult(
            [...customerTotals.values()]
              .map((row) => ({ ...row, totalSales: Math.round(row.totalSales * 100) / 100 }))
              .sort((a, b) => b.totalSales - a.totalSales || a.custNo.localeCompare(b.custNo))
              .slice(0, limit)
          );
        }
        if (query.includes('GROUP BY s.transNo')) {
          const limit = Number(params[params.length - 1]);
          return queryResult(
            salesInRange(params)
              .map((sale) => ({
                transNo: sale.transNo,
                salesDate: sale.salesDate,
                custNo: sale.custNo,
                custName: state.customers.find((row) => row.custNo === sale.custNo)?.custName,
                totalAmount: amountForSale(sale),
              }))
              .sort((a, b) => b.totalAmount - a.totalAmount || a.transNo.localeCompare(b.transNo))
              .slice(0, limit)
          );
        }

        throw new Error(`Unhandled end-to-end workflow query: ${query}`);
      },
    },
  };
}

function startServer(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function cookieFrom(response) {
  const setCookie = response.headers.get('set-cookie');
  assert.ok(setCookie, 'login should issue a session cookie');
  return setCookie.split(';', 1)[0];
}

async function request(baseUrl, route, { method = 'GET', cookie, body } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
    headers: response.headers,
  };
}

test('registration, Superadmin rights approval, sale, payment, balance, and BI reports work end to end', async (t) => {
  const originalGetPool = poolModule.getPool;
  const superadminHash = await bcrypt.hash(superadminPassword, 4);
  const workflow = createWorkflowPool(superadminHash);
  poolModule.getPool = () => workflow.pool;

  const server = await startServer(createApp());
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    poolModule.getPool = originalGetPool;
    await new Promise((resolve) => server.close(resolve));
  });

  const registration = await request(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: {
      firstName: 'Workflow',
      lastName: 'Seller',
      email: 'workflow.seller@example.invalid',
      password: userPassword,
      confirmPassword: userPassword,
    },
  });
  assert.equal(registration.status, 201);
  const userId = registration.body.user.userId;
  assert.equal(registration.body.user.role, 'User');
  assert.equal(registration.body.user.status, 'Active');
  assert.equal(registration.body.user.passwordHash, undefined);

  const userLogin = await request(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { email: 'workflow.seller@example.invalid', password: userPassword },
  });
  assert.equal(userLogin.status, 200);
  const userCookie = cookieFrom(userLogin);

  const beforeApproval = await request(baseUrl, '/api/sales', {
    method: 'POST',
    cookie: userCookie,
    body: { salesDate: reportDate, custNo: 'C-E2E', empNo: 'E-E2E' },
  });
  assert.equal(beforeApproval.status, 403);

  const superadminLogin = await request(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: {
      email: 'workflow.superadmin@example.invalid',
      password: superadminPassword,
    },
  });
  assert.equal(superadminLogin.status, 200);
  const superadminCookie = cookieFrom(superadminLogin);

  const approval = await request(baseUrl, `/api/users/${userId}/rights`, {
    method: 'PUT',
    cookie: superadminCookie,
    body: {
      rightCodes: ['sale.add', 'saledetail.add', 'report.top_sales', 'report.top_customers'],
    },
  });
  assert.equal(approval.status, 200);
  assert.deepEqual(approval.body.granted.sort(), [
    'report.top_customers',
    'report.top_sales',
    'sale.add',
    'saledetail.add',
  ]);

  const customerOptions = await request(baseUrl, '/api/sales/dropdowns/customers', {
    cookie: userCookie,
  });
  const employeeOptions = await request(baseUrl, '/api/sales/dropdowns/employees', {
    cookie: userCookie,
  });
  assert.equal(customerOptions.status, 200);
  assert.ok(customerOptions.body.customers.some((customer) => customer.custNo === 'C-E2E'));
  assert.equal(employeeOptions.status, 200);
  assert.ok(employeeOptions.body.employees.some((employee) => employee.empNo === 'E-E2E'));

  const sale = await request(baseUrl, '/api/sales', {
    method: 'POST',
    cookie: userCookie,
    body: { salesDate: reportDate, custNo: 'C-E2E', empNo: 'E-E2E' },
  });
  assert.equal(sale.status, 201);
  assert.equal(sale.body.sale.transNo, 'TR000001');

  const line = await request(baseUrl, `/api/sales/${sale.body.sale.transNo}/details`, {
    method: 'POST',
    cookie: userCookie,
    body: { prodCode: 'P-E2E', quantity: 3 },
  });
  assert.equal(line.status, 201);
  assert.equal(line.body.detail.unitPrice, 20);
  assert.equal(line.body.detail.lineTotal, 60);

  const payment = await request(baseUrl, '/api/payments', {
    method: 'POST',
    cookie: userCookie,
    body: {
      ORNo: 'OR-E2E-01',
      transNo: sale.body.sale.transNo,
      payDate: reportDate,
      amount: 25,
    },
  });
  assert.equal(payment.status, 201);
  assert.equal(payment.body.payment.remainingBalance, 35);

  const balance = await request(
    baseUrl,
    `/api/sales/${sale.body.sale.transNo}/balance`,
    { cookie: userCookie }
  );
  assert.equal(balance.status, 200);
  assert.deepEqual(
    {
      totalAmount: balance.body.totalAmount,
      paidAmount: balance.body.paidAmount,
      balance: balance.body.balance,
    },
    { totalAmount: 60, paidAmount: 25, balance: 35 }
  );

  const dateFilter = `fromDate=${reportDate}&toDate=${reportDate}&topN=10`;
  const topSales = await request(baseUrl, `/api/reports/top-sales?${dateFilter}`, {
    cookie: userCookie,
  });
  const topCustomers = await request(baseUrl, `/api/reports/top-customers?${dateFilter}`, {
    cookie: userCookie,
  });
  assert.equal(topSales.status, 200);
  assert.equal(topCustomers.status, 200);
  assert.equal(topSales.body.rows[0].transNo, sale.body.sale.transNo);
  assert.equal(topSales.body.rows[0].totalAmount, 60);
  assert.equal(topCustomers.body.rows[0].custNo, 'C-E2E');
  assert.equal(topCustomers.body.rows[0].totalSales, 60);
  assert.equal(topSales.body.grandTotalSales, 60);
  assert.equal(topCustomers.body.grandTotalSales, 60);
});
