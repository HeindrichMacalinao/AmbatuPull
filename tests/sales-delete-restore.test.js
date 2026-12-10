'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const dbPool = require('../src/db/pool');
const salesService = require('../src/services/salesService');
const { createApp } = require('../src/expressApp');

function requestApp(app, { method = 'DELETE', path, headers: extraHeaders = {}, body } = {}) {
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

test('listSales returns $0.00 total for Inactive sales (Figure 23)', async (t) => {
  const originalGetPool = dbPool.getPool;
  t.after(() => {
    dbPool.getPool = originalGetPool;
  });

  dbPool.getPool = () => ({
    query: async (sql) => {
      if (sql.includes('GROUP BY status')) return { rows: [{ status: 'Inactive', count: 1 }] };
      if (sql.includes('FROM SALES s')) {
        return {
          rows: [
            {
              transNo: 'T-004',
              salesDate: '2026-01-10',
              custNo: 'C0001',
              custName: 'Acme',
              empNo: '00005',
              firstName: 'Juan',
              lastName: 'Santos',
              totalAmount: 999.99,
              status: 'Inactive',
              stamp: 'DELETED admin 2026-01-11 09:00 AM',
            },
          ],
        };
      }
      return { rows: [] };
    },
  });

  const res = await salesService.listSales({
    requester: { userId: 1, role: 'Admin' },
    status: 'Inactive',
  });
  assert.equal(res.sales[0].total, 0);
  assert.equal(res.sales[0].totalAmount, 0);
});

test('Express HTTP integration: DELETE /api/sales/:transNo, POST /restore, and Sales RBAC', async (t) => {
  const originalGetPool = dbPool.getPool;
  t.after(() => {
    dbPool.getPool = originalGetPool;
  });

  let currentStatus = 'Active';
  dbPool.getPool = () => ({
    query: async (sql) => {
      if (sql.includes('FROM user_permission')) return { rows: [] };
      if (sql.includes('SELECT * FROM SALES')) {
        return { rows: [{ transNo: 'TR000001', salesDate: '2026-01-15', status: currentStatus }] };
      }
      return { rows: [] };
    },
  });

  const app = createApp();
  const adminHeaders = { 'x-user-id': '1', 'x-user-role': 'Admin', 'x-user-email': 'admin@hope.local' };
  const userNoRights = { 'x-user-id': '5', 'x-user-role': 'User', 'x-user-rights': JSON.stringify(['hr.view']) };

  const unauth = await requestApp(app, { method: 'DELETE', path: '/api/sales/TR000001' });
  assert.equal(unauth.status, 401);

  const forbidden = await requestApp(app, { method: 'DELETE', path: '/api/sales/TR000001', headers: userNoRights });
  assert.equal(forbidden.status, 403);

  const delRes = await requestApp(app, { method: 'DELETE', path: '/api/sales/TR000001', headers: adminHeaders });
  assert.equal(delRes.status, 200);
  assert.equal(delRes.body.status, 'Inactive');
  assert.equal(delRes.body.total, 0);

  currentStatus = 'Inactive';
  const userRestore = await requestApp(app, {
    method: 'POST',
    path: '/api/sales/TR000001/restore',
    headers: { 'x-user-id': '5', 'x-user-role': 'User', 'x-user-rights': JSON.stringify(['sale.delete']) },
  });
  assert.equal(userRestore.status, 403);

  const adminRestore = await requestApp(app, {
    method: 'POST',
    path: '/api/sales/TR000001/restore',
    headers: adminHeaders,
  });
  assert.equal(adminRestore.status, 200);
  assert.equal(adminRestore.body.status, 'Active');
});
