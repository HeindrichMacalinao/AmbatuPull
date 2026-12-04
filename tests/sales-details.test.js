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

test('listSaleDetails calculates lineTotal and totalAmount using historical PRICEHIST', async (t) => {
  const originalGetPool = dbPool.getPool;
  t.after(() => {
    dbPool.getPool = originalGetPool;
  });

  dbPool.getPool = () => ({
    query: async (sql) => {
      if (sql.includes('FROM SALES WHERE')) {
        return { rows: [{ transNo: 'TR000001', salesDate: '2026-01-15', status: 'Active' }] };
      }
      if (sql.includes('FROM SALESDETAIL sd')) {
        return {
          rows: [
            {
              transNo: 'TR000001',
              prodCode: 'P001',
              description: 'Widget A',
              quantity: 3,
              unitPrice: 125.5,
              status: 'Active',
              stamp: 'CREATED admin 2026-01-15 09:00 AM',
            },
          ],
        };
      }
      return { rows: [] };
    },
  });

  const result = await salesService.listSaleDetails({
    transNo: 'TR000001',
    requester: { userId: 1, role: 'Admin' },
  });

  assert.equal(result.total, 1);
  assert.equal(result.details[0].unitPrice, 125.5);
  assert.equal(result.details[0].lineTotal, 376.5);
  assert.equal(result.totalAmount, 376.5);
});

test('addSaleDetail enforces positive integer quantity, active product, duplicate check (409), and CREATED stamp', async (t) => {
  const originalGetPool = dbPool.getPool;
  t.after(() => {
    dbPool.getPool = originalGetPool;
  });

  let duplicate = false;
  dbPool.getPool = () => ({
    query: async (sql) => {
      if (sql.includes('FROM SALES WHERE')) return { rows: [{ transNo: 'TR000001', salesDate: '2026-01-15', status: 'Active' }] };
      if (sql.includes('FROM PRODUCT WHERE')) return { rows: [{ prodCode: 'P001', description: 'Widget A', status: 'Active' }] };
      if (sql.includes('SELECT 1 FROM SALESDETAIL')) return duplicate ? { rows: [{ '?column?': 1 }] } : { rows: [] };
      if (sql.includes('FROM PRICEHIST')) return { rows: [{ unitPrice: 100 }] };
      return { rows: [] };
    },
  });

  const admin = { userId: 1, role: 'Admin', email: 'admin@hope.local' };

  await assert.rejects(
    () => salesService.addSaleDetail({ transNo: 'TR000001', data: { prodCode: 'P001', quantity: 0 }, requester: admin }),
    (err) => err.status === 400
  );

  const added = await salesService.addSaleDetail({
    transNo: 'TR000001',
    data: { prodCode: 'P001', quantity: 4 },
    requester: admin,
  });
  assert.equal(added.unitPrice, 100);
  assert.equal(added.lineTotal, 400);
  assert.match(added.stamp, /^CREATED admin@hope\.local /);

  duplicate = true;
  await assert.rejects(
    () => salesService.addSaleDetail({ transNo: 'TR000001', data: { prodCode: 'P001', quantity: 2 }, requester: admin }),
    (err) => err.status === 409
  );
});

test('Express HTTP integration: /api/sales/:transNo/details CRUD & RBAC', async (t) => {
  const originalGetPool = dbPool.getPool;
  t.after(() => {
    dbPool.getPool = originalGetPool;
  });

  dbPool.getPool = () => ({
    query: async (sql) => {
      if (sql.includes('FROM user_permission')) return { rows: [] };
      if (sql.includes('FROM SALES WHERE')) return { rows: [{ transNo: 'TR000001', salesDate: '2026-01-15', status: 'Active' }] };
      if (sql.includes('FROM PRODUCT WHERE')) return { rows: [{ prodCode: 'P001', description: 'Widget A', status: 'Active' }] };
      if (sql.includes('SELECT 1 FROM SALESDETAIL')) return { rows: [] };
      if (sql.includes('SELECT * FROM SALESDETAIL')) return { rows: [{ transNo: 'TR000001', prodCode: 'P001', quantity: 2, status: 'Active' }] };
      if (sql.includes('FROM PRICEHIST')) return { rows: [{ unitPrice: 50 }] };
      if (sql.includes('FROM SALESDETAIL sd')) return { rows: [] };
      return { rows: [] };
    },
  });

  const app = createApp();
  const adminHeaders = { 'x-user-id': '1', 'x-user-role': 'Admin', 'x-user-email': 'admin@hope.local' };
  const userNoRights = { 'x-user-id': '5', 'x-user-role': 'User', 'x-user-rights': JSON.stringify(['sale.add']) };

  const forbiddenAdd = await requestApp(app, {
    method: 'POST',
    path: '/api/sales/TR000001/details',
    headers: userNoRights,
    body: { prodCode: 'P001', quantity: 2 },
  });
  assert.equal(forbiddenAdd.status, 403);

  const postRes = await requestApp(app, {
    method: 'POST',
    path: '/api/sales/TR000001/details',
    headers: adminHeaders,
    body: { prodCode: 'P001', quantity: 2 },
  });
  assert.equal(postRes.status, 201);
  assert.equal(postRes.body.lineTotal, 100);

  const putRes = await requestApp(app, {
    method: 'PUT',
    path: '/api/sales/TR000001/details/P001',
    headers: adminHeaders,
    body: { quantity: 5 },
  });
  assert.equal(putRes.status, 200);
  assert.equal(putRes.body.quantity, 5);

  const delRes = await requestApp(app, {
    method: 'DELETE',
    path: '/api/sales/TR000001/details/P001',
    headers: adminHeaders,
  });
  assert.equal(delRes.status, 200);
  assert.equal(delRes.body.status, 'Inactive');
});

test('Guards: Inactive sale/line item, missing PRICEHIST, and saledetail.view enforcement', async (t) => {
  const originalGetPool = dbPool.getPool;
  t.after(() => {
    dbPool.getPool = originalGetPool;
  });

  let saleStatus = 'Inactive';
  let detailStatus = 'Inactive';
  let hasPrice = false;

  dbPool.getPool = () => ({
    query: async (sql) => {
      if (sql.includes('FROM user_permission')) return { rows: [] };
      if (sql.includes('FROM SALES WHERE')) return { rows: [{ transNo: 'TR000001', salesDate: '2026-01-15', status: saleStatus }] };
      if (sql.includes('FROM PRODUCT WHERE')) return { rows: [{ prodCode: 'P001', description: 'Widget A', status: 'Active' }] };
      if (sql.includes('SELECT 1 FROM SALESDETAIL')) return { rows: [] };
      if (sql.includes('SELECT * FROM SALESDETAIL')) return { rows: [{ transNo: 'TR000001', prodCode: 'P001', quantity: 2, status: detailStatus }] };
      if (sql.includes('FROM PRICEHIST')) return hasPrice ? { rows: [{ unitPrice: 50 }] } : { rows: [] };
      return { rows: [] };
    },
  });

  const admin = { userId: 1, role: 'Admin', email: 'admin@hope.local' };
  const userNoView = { userId: 5, role: 'User', rights: ['sale.add'] };
  const userWithView = { userId: 5, role: 'User', rights: ['saledetail.view'] };

  // Missing saledetail.view -> 403
  await assert.rejects(
    () => salesService.listSaleDetails({ transNo: 'TR000001', requester: userNoView }),
    (err) => err.status === 403
  );

  // User viewing Inactive sale -> 404
  await assert.rejects(
    () => salesService.listSaleDetails({ transNo: 'TR000001', requester: userWithView }),
    (err) => err.status === 404
  );

  // Mutating Inactive sale -> 400
  await assert.rejects(
    () => salesService.addSaleDetail({ transNo: 'TR000001', data: { prodCode: 'P001', quantity: 1 }, requester: admin }),
    (err) => err.status === 400
  );

  // Active sale, Inactive line item on PUT -> 400
  saleStatus = 'Active';
  await assert.rejects(
    () => salesService.updateSaleDetail({ transNo: 'TR000001', prodCode: 'P001', data: { quantity: 3 }, requester: admin }),
    (err) => err.status === 400
  );

  // Active sale, missing PRICEHIST on POST -> 400
  await assert.rejects(
    () => salesService.addSaleDetail({ transNo: 'TR000001', data: { prodCode: 'P001', quantity: 2 }, requester: admin }),
    (err) => err.status === 400
  );
});
