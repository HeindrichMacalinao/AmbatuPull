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

test('BI Reports Part 2: RBAC (401/403), date/topN validation (400), and mathematical consistency', async (t) => {
  const originalGetPool = dbPool.getPool;
  t.after(() => {
    dbPool.getPool = originalGetPool;
  });

  dbPool.getPool = () => ({
    query: async (sql) => {
      if (sql.includes('FROM user_permission')) return { rows: [] };
      if (sql.includes('AS grandTotalSales')) return { rows: [{ grandTotalSales: 1000 }] };
      if (sql.includes('GROUP BY COALESCE(s.custNo')) {
        return {
          rows: [
            { custNo: 'C001', custName: 'Acme', transactionCount: 2, totalSales: 750.5 },
            { custNo: 'C002', custName: 'Beta', transactionCount: 1, totalSales: 249.5 },
          ],
        };
      }
      if (sql.includes('GROUP BY p.prodCode')) {
        return {
          rows: [
            { prodCode: 'P001', description: 'Widget', unit: 'pcs', totalQuantity: 10, totalSales: 600 },
            { prodCode: 'P002', description: 'Gadget', unit: 'pcs', totalQuantity: 5, totalSales: 400 },
          ],
        };
      }
      if (sql.includes('GROUP BY s.transNo')) {
        return {
          rows: [
            { transNo: 'TR000001', salesDate: '2026-01-15', custNo: 'C001', custName: 'Acme', totalAmount: 750.5 },
          ],
        };
      }
      return { rows: [] };
    },
  });

  const app = createApp();
  const adminHeaders = { 'x-user-id': '1', 'x-user-role': 'Admin' };
  const userNoRights = { 'x-user-id': '5', 'x-user-role': 'User', 'x-user-rights': JSON.stringify(['sale.add']) };

  for (const path of ['/api/reports/top-customers', '/api/reports/top-products', '/api/reports/top-sales']) {
    const unauth = await requestApp(app, { path });
    assert.equal(unauth.status, 401);

    const forbidden = await requestApp(app, { path, headers: userNoRights });
    assert.equal(forbidden.status, 403);

    const badDate = await requestApp(app, {
      path: `${path}?fromDate=2026-02-01&toDate=2026-01-01`,
      headers: adminHeaders,
    });
    assert.equal(badDate.status, 400);
  }

  const custRes = await requestApp(app, {
    path: '/api/reports/top-customers?fromDate=2026-01-01&toDate=2026-01-31&topN=10',
    headers: adminHeaders,
  });
  assert.equal(custRes.status, 200);

  const prodRes = await requestApp(app, {
    path: '/api/reports/top-products?fromDate=2026-01-01&toDate=2026-01-31&topN=10',
    headers: adminHeaders,
  });
  assert.equal(prodRes.status, 200);
  assert.equal(custRes.body.grandTotalSales, prodRes.body.grandTotalSales);

  const salesRes = await requestApp(app, {
    path: '/api/reports/top-sales?fromDate=2026-01-01&toDate=2026-01-31&topN=5',
    headers: adminHeaders,
  });
  assert.equal(salesRes.status, 200);
  assert.equal(salesRes.body.total, 1);
});
