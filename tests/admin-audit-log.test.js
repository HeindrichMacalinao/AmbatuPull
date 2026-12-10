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

test('GET /api/admin/audit-log enforces Superadmin-only gate, filtering, and pagination', async (t) => {
  const originalGetPool = dbPool.getPool;
  t.after(() => {
    dbPool.getPool = originalGetPool;
  });

  let capturedSql = '';
  let capturedParams = [];
  dbPool.getPool = () => ({
    query: async (sql, params = []) => {
      if (sql.includes('COUNT(*) AS total')) return { rows: [{ total: 1 }] };
      if (sql.includes('FROM audit_log')) {
        capturedSql = sql;
        capturedParams = params;
        return {
          rows: [
            {
              id: 42,
              performedBy: 'admin@hope.local',
              action: 'CREATED',
              tableName: 'SALES',
              recordId: 'TR000001',
              details: '{}',
              timestamp: '2026-01-15T09:00:00Z',
            },
          ],
        };
      }
      return { rows: [] };
    },
  });

  const app = createApp();

  const unauth = await requestApp(app, { path: '/api/admin/audit-log' });
  assert.equal(unauth.status, 401);

  const userRes = await requestApp(app, {
    path: '/api/admin/audit-log',
    headers: { 'x-user-id': '5', 'x-user-role': 'User' },
  });
  assert.equal(userRes.status, 403);

  const adminRes = await requestApp(app, {
    path: '/api/admin/audit-log',
    headers: { 'x-user-id': '2', 'x-user-role': 'Admin' },
  });
  assert.equal(adminRes.status, 403);

  const superRes = await requestApp(app, {
    path: '/api/admin/audit-log?action=CREATED&tableName=SALES&userId=admin&startDate=2026-01-01&endDate=2026-01-31&page=1&limit=10',
    headers: { 'x-user-id': '1', 'x-user-role': 'Superadmin' },
  });
  assert.equal(superRes.status, 200);
  assert.equal(superRes.body.total, 1);
  assert.equal(superRes.body.logs[0].id, 42);
  assert.equal(superRes.body.page, 1);
  assert.equal(superRes.body.limit, 10);
  assert.ok(capturedSql.includes('ORDER BY timestamp DESC, id DESC'));
  assert.ok(capturedParams.includes('CREATED'));
  assert.ok(capturedParams.includes('SALES'));
});
