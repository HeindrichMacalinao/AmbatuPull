'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const dbPool = require('../src/db/pool');
const salesService = require('../src/services/salesService');
const { createApp } = require('../src/expressApp');

function requestApp(app, { method = 'GET', path, headers: extraHeaders = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const payload = body ? JSON.stringify(body) : null;
      const headers = { ...extraHeaders };
      if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }

      const req = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          server.close();
          try {
            resolve({ status: res.statusCode, body: JSON.parse(data) });
          } catch {
            resolve({ status: res.statusCode, body: data });
          }
        });
      });

      req.on('error', (err) => {
        server.close();
        reject(err);
      });

      if (payload) req.write(payload);
      req.end();
    });
  });
}

test('generateNextTransNo increments TR000001 -> TR000002 and defaults to TR000001', async () => {
  const emptyPool = { query: async () => ({ rows: [] }) };
  assert.equal(await salesService.generateNextTransNo(emptyPool), 'TR000001');

  const existingPool = { query: async () => ({ rows: [{ transNo: 'TR000041' }] }) };
  assert.equal(await salesService.generateNextTransNo(existingPool), 'TR000042');
});

test('listSales masks status/stamp for User and returns counts/totalAmount for Admin', async (t) => {
  const originalGetPool = dbPool.getPool;
  t.after(() => {
    dbPool.getPool = originalGetPool;
  });

  dbPool.getPool = () => ({
    query: async (sql) => {
      if (sql.includes('GROUP BY status')) {
        return { rows: [{ status: 'Active', count: 2 }, { status: 'Inactive', count: 1 }] };
      }
      if (sql.includes('FROM SALES s')) {
        return {
          rows: [
            {
              transNo: 'TR000001',
              salesDate: '2026-01-10',
              custNo: 'C0001',
              custName: 'Acme Corp',
              empNo: '00005',
              firstName: 'Juan',
              lastName: 'Santos',
              totalAmount: 1500,
              status: 'Active',
              stamp: 'CREATED admin 2026-01-10 09:00 AM',
            },
          ],
        };
      }
      return { rows: [] };
    },
  });

  const userRes = await salesService.listSales({
    requester: { userId: 5, role: 'User', rights: ['sales.add'] },
    status: 'All',
  });
  assert.equal(userRes.total, 1);
  assert.equal(userRes.sales[0].status, undefined);
  assert.equal(userRes.sales[0].stamp, undefined);
  assert.equal(userRes.sales[0].totalAmount, 1500);
  assert.equal(userRes.counts, undefined);

  const adminRes = await salesService.listSales({
    requester: { userId: 1, role: 'Admin' },
    status: 'All',
  });
  assert.equal(adminRes.sales[0].status, 'Active');
  assert.ok(adminRes.sales[0].stamp);
  assert.deepEqual(adminRes.counts, { active: 2, inactive: 1, all: 3 });
});

test('createSale validates active customer/employee, auto-generates transNo, and writes CREATED stamp', async (t) => {
  const originalGetPool = dbPool.getPool;
  t.after(() => {
    dbPool.getPool = originalGetPool;
  });

  const queries = [];
  dbPool.getPool = () => ({
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('FROM CUSTOMER')) return { rows: [{ custNo: 'C0001', custName: 'Acme', status: 'Active' }] };
      if (sql.includes('FROM EMPLOYEE')) return { rows: [{ empNo: '00005', status: 'Active' }] };
      if (sql.includes('SELECT transNo FROM SALES')) return { rows: [{ transNo: 'TR000009' }] };
      return { rows: [] };
    },
  });

  const sale = await salesService.createSale({
    data: { transNo: 'HACKED', salesDate: '2026-02-01', custNo: 'C0001', empNo: '00005' },
    requester: { userId: 1, role: 'Admin', email: 'admin@hope.local' },
  });

  assert.equal(sale.transNo, 'TR000010');
  assert.equal(sale.status, 'Active');
  assert.match(sale.stamp, /^CREATED admin@hope\.local /);
  assert.ok(queries.some((q) => q.sql.includes('INSERT INTO audit_log')));
});

test('Express HTTP integration: /api/sales and dropdowns', async (t) => {
  const originalGetPool = dbPool.getPool;
  t.after(() => {
    dbPool.getPool = originalGetPool;
  });

  dbPool.getPool = () => ({
    query: async (sql) => {
      if (sql.includes('FROM user_permission')) return { rows: [] };
      if (sql.includes('FROM CUSTOMER WHERE status')) return { rows: [{ custNo: 'C0001', custName: 'Acme', payTerm: '30D' }] };
      if (sql.includes('FROM EMPLOYEE WHERE status')) return { rows: [{ empNo: '00005', firstName: 'Juan', lastName: 'Santos' }] };
      if (sql.includes('FROM CUSTOMER WHERE custNo')) return { rows: [{ custNo: 'C0001', custName: 'Acme', status: 'Active' }] };
      if (sql.includes('FROM EMPLOYEE WHERE empNo')) return { rows: [{ empNo: '00005', status: 'Active' }] };
      if (sql.includes('SELECT transNo FROM SALES')) return { rows: [{ transNo: 'TR000001' }] };
      if (sql.includes('GROUP BY status')) return { rows: [{ status: 'Active', count: 1 }] };
      if (sql.includes('FROM SALES s')) return { rows: [] };
      return { rows: [] };
    },
  });

  const app = createApp();
  const adminHeaders = { 'x-user-id': '1', 'x-user-role': 'Admin', 'x-user-email': 'admin@hope.local' };
  const userNoRights = { 'x-user-id': '5', 'x-user-role': 'User', 'x-user-rights': JSON.stringify(['hr.view']) };

  const unauthRes = await requestApp(app, { method: 'GET', path: '/api/sales' });
  assert.equal(unauthRes.status, 401);

  const forbiddenRes = await requestApp(app, {
    method: 'POST',
    path: '/api/sales',
    headers: userNoRights,
    body: { salesDate: '2026-02-01', custNo: 'C0001', empNo: '00005' },
  });
  assert.equal(forbiddenRes.status, 403);

  const createRes = await requestApp(app, {
    method: 'POST',
    path: '/api/sales',
    headers: adminHeaders,
    body: { salesDate: '2026-02-01', custNo: 'C0001', empNo: '00005' },
  });
  assert.equal(createRes.status, 201);
  assert.equal(createRes.body.transNo, 'TR000002');

  const custDrop = await requestApp(app, {
    method: 'GET',
    path: '/api/sales/dropdowns/customers',
    headers: adminHeaders,
  });
  assert.equal(custDrop.status, 200);
  assert.equal(custDrop.body.customers.length, 1);

  const empDrop = await requestApp(app, {
    method: 'GET',
    path: '/api/sales/dropdowns/employees',
    headers: adminHeaders,
  });
  assert.equal(empDrop.status, 200);
  assert.equal(empDrop.body.employees.length, 1);
});
