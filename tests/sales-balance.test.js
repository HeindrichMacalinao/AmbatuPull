'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const dbPool = require('../src/db/pool');
const { createApp } = require('../src/expressApp');

function requestApp(app, { method = 'GET', path, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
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
      req.end();
    });
  });
}

test('Transaction & Customer Balance APIs: live total - payments calculation and RBAC', async (t) => {
  const originalGetPool = dbPool.getPool;
  t.after(() => {
    dbPool.getPool = originalGetPool;
  });

  let paid = 300;
  dbPool.getPool = () => ({
    query: async (sql) => {
      if (sql.includes('FROM user_permission')) return { rows: [] };
      if (sql.includes('FROM SALES WHERE')) return { rows: [{ transNo: 'TR000001', salesDate: '2026-01-15', status: 'Active' }] };
      if (sql.includes('FROM CUSTOMER WHERE')) return { rows: [{ custNo: 'C0001', custName: 'Acme Corp', status: 'Active' }] };
      if (sql.includes('AS totalAmount')) return { rows: [{ totalAmount: 1000 }] };
      if (sql.includes('AS totalPaid')) return { rows: [{ totalPaid: paid }] };
      if (sql.includes('AS paidAmount')) return { rows: [{ paidAmount: paid }] };
      return { rows: [] };
    },
  });

  const app = createApp();
  const adminHeaders = { 'x-user-id': '1', 'x-user-role': 'Admin' };
  const userNoRights = { 'x-user-id': '5', 'x-user-role': 'User', 'x-user-rights': JSON.stringify(['hr.view']) };

  const unauth = await requestApp(app, { path: '/api/sales/TR000001/balance' });
  assert.equal(unauth.status, 401);

  const forbidden = await requestApp(app, { path: '/api/sales/TR000001/balance', headers: userNoRights });
  assert.equal(forbidden.status, 403);

  const txBal1 = await requestApp(app, { path: '/api/sales/TR000001/balance', headers: adminHeaders });
  assert.equal(txBal1.status, 200);
  assert.equal(txBal1.body.totalAmount, 1000);
  assert.equal(txBal1.body.paidAmount, 300);
  assert.equal(txBal1.body.balance, 700);

  // Simulate payment recorded -> live balance updates immediately
  paid = 750;
  const txBal2 = await requestApp(app, { path: '/api/sales/TR000001/balance', headers: adminHeaders });
  assert.equal(txBal2.body.paidAmount, 750);
  assert.equal(txBal2.body.balance, 250);

  const custBal = await requestApp(app, { path: '/api/customers/C0001/balance', headers: adminHeaders });
  assert.equal(custBal.status, 200);
  assert.equal(custBal.body.totalAmount, 1000);
  assert.equal(custBal.body.paidAmount, 750);
  assert.equal(custBal.body.balance, 250);
});
