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

test('listSalePayments returns payments and remainingBalance, masking status/stamp for User', async (t) => {
  const originalGetPool = dbPool.getPool;
  t.after(() => {
    dbPool.getPool = originalGetPool;
  });

  dbPool.getPool = () => ({
    query: async (sql) => {
      if (sql.includes('FROM SALES WHERE')) return { rows: [{ transNo: 'TR000001', salesDate: '2026-01-15', status: 'Active' }] };
      if (sql.includes('AS totalPaid')) return { rows: [{ totalPaid: 400 }] };
      if (sql.includes('AS totalAmount')) return { rows: [{ totalAmount: 1000 }] };
      if (sql.includes('FROM PAYMENT WHERE transNo = $1')) {
        return {
          rows: [
            { ORNo: 'OR000001', payDate: '2026-01-16', amount: 400, transNo: 'TR000001', status: 'Active', stamp: 'CREATED admin' },
          ],
        };
      }
      return { rows: [] };
    },
  });

  const userRes = await salesService.listSalePayments({
    transNo: 'TR000001',
    requester: { userId: 5, role: 'User', rights: ['payment.add'] },
  });

  assert.equal(userRes.total, 1);
  assert.equal(userRes.totalAmount, 1000);
  assert.equal(userRes.totalPaid, 400);
  assert.equal(userRes.remainingBalance, 600);
  assert.equal(userRes.payments[0].status, undefined);
  assert.equal(userRes.payments[0].stamp, undefined);
});

test('recordPayment prevents negative/zero amount, overpayment, duplicate ORNo, and writes CREATED stamp', async (t) => {
  const originalGetPool = dbPool.getPool;
  t.after(() => {
    dbPool.getPool = originalGetPool;
  });

  let duplicate = false;
  dbPool.getPool = () => ({
    query: async (sql) => {
      if (sql.includes('FROM SALES WHERE')) return { rows: [{ transNo: 'TR000001', salesDate: '2026-01-15', status: 'Active' }] };
      if (sql.includes('SELECT 1 FROM PAYMENT')) return duplicate ? { rows: [{ '?column?': 1 }] } : { rows: [] };
      if (sql.includes('AS totalAmount')) return { rows: [{ totalAmount: 500 }] };
      if (sql.includes('AS totalPaid')) return { rows: [{ totalPaid: 200 }] };
      return { rows: [] };
    },
  });

  const admin = { userId: 1, role: 'Admin', email: 'admin@hope.local' };

  await assert.rejects(
    () =>
      salesService.recordPayment({
        data: { ORNo: 'OR000010', transNo: 'TR000001', payDate: '2026-01-20', amount: -50 },
        requester: admin,
      }),
    (err) => err.status === 400
  );

  await assert.rejects(
    () =>
      salesService.recordPayment({
        data: { ORNo: 'OR000010', transNo: 'TR000001', payDate: '2026-01-20', amount: 301 },
        requester: admin,
      }),
    (err) => err.status === 400
  );

  const ok = await salesService.recordPayment({
    data: { ORNo: 'OR000010', transNo: 'TR000001', payDate: '2026-01-20', amount: 300 },
    requester: admin,
  });
  assert.equal(ok.ORNo, 'OR000010');
  assert.equal(ok.remainingBalance, 0);
  assert.match(ok.stamp, /^CREATED admin@hope\.local /);

  duplicate = true;
  await assert.rejects(
    () =>
      salesService.recordPayment({
        data: { ORNo: 'OR000010', transNo: 'TR000001', payDate: '2026-01-20', amount: 100 },
        requester: admin,
      }),
    (err) => err.status === 409
  );
});

test('Express HTTP integration: POST /api/payments and GET /api/sales/:transNo/payments', async (t) => {
  const originalGetPool = dbPool.getPool;
  t.after(() => {
    dbPool.getPool = originalGetPool;
  });

  dbPool.getPool = () => ({
    query: async (sql) => {
      if (sql.includes('FROM user_permission')) return { rows: [] };
      if (sql.includes('FROM SALES WHERE')) return { rows: [{ transNo: 'TR000001', salesDate: '2026-01-15', status: 'Active' }] };
      if (sql.includes('SELECT 1 FROM PAYMENT')) return { rows: [] };
      if (sql.includes('AS totalAmount')) return { rows: [{ totalAmount: 1000 }] };
      if (sql.includes('AS totalPaid')) return { rows: [{ totalPaid: 0 }] };
      if (sql.includes('FROM PAYMENT WHERE transNo = $1')) return { rows: [] };
      return { rows: [] };
    },
  });

  const app = createApp();
  const adminHeaders = { 'x-user-id': '1', 'x-user-role': 'Admin', 'x-user-email': 'admin@hope.local' };
  const userNoRight = { 'x-user-id': '5', 'x-user-role': 'User', 'x-user-rights': JSON.stringify(['sale.add']) };

  const forbidden = await requestApp(app, {
    method: 'POST',
    path: '/api/payments',
    headers: userNoRight,
    body: { ORNo: 'OR000020', transNo: 'TR000001', payDate: '2026-01-20', amount: 100 },
  });
  assert.equal(forbidden.status, 403);

  const created = await requestApp(app, {
    method: 'POST',
    path: '/api/payments',
    headers: adminHeaders,
    body: { ORNo: 'OR000020', transNo: 'TR000001', payDate: '2026-01-20', amount: 250 },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.remainingBalance, 750);

  const history = await requestApp(app, {
    method: 'GET',
    path: '/api/sales/TR000001/payments',
    headers: adminHeaders,
  });
  assert.equal(history.status, 200);
  assert.equal(history.body.totalAmount, 1000);
});
