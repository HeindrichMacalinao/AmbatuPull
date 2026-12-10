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

test('BI Reports Part 1: RBAC enforcement (401/403) and structured JSON payloads', async (t) => {
  const originalGetPool = dbPool.getPool;
  t.after(() => {
    dbPool.getPool = originalGetPool;
  });

  dbPool.getPool = () => ({
    query: async (sql) => {
      if (sql.includes('FROM user_permission')) return { rows: [] };
      if (sql.includes('FROM PRODUCT p')) {
        return { rows: [{ prodCode: 'P001', description: 'Widget', unit: 'pcs', currentPrice: 99.5 }] };
      }
      if (sql.includes('FROM EMPLOYEE') && sql.includes('sepDate IS NULL')) {
        return { rows: [{ empNo: 'E001', lastName: 'Santos', firstName: 'Juan', gender: 'M', birthDate: '1990-01-01', hireDate: '2020-01-01' }] };
      }
      if (sql.includes('FROM EMPLOYEE') && sql.includes('sepDate, status')) {
        return { rows: [{ empNo: 'E001', lastName: 'Santos', firstName: 'Juan', gender: 'M', birthDate: '1990-01-01', hireDate: '2020-01-01', sepDate: null, status: 'Active' }] };
      }
      if (sql.includes('FROM EMPLOYEE WHERE empNo')) {
        return { rows: [{ empNo: 'E001', lastName: 'Santos', firstName: 'Juan', hireDate: '2020-01-01', sepDate: null, status: 'Active' }] };
      }
      if (sql.includes('FROM JOBHISTORY jh')) {
        return { rows: [{ effDate: '2025-01-01', jobCode: 'DEV', jobDesc: 'Developer', deptCode: 'IT', deptName: 'IT', salary: 50000, status: 'Active' }] };
      }
      return { rows: [] };
    },
  });

  const app = createApp();
  const adminHeaders = { 'x-user-id': '1', 'x-user-role': 'Admin' };
  const userNoRights = { 'x-user-id': '5', 'x-user-role': 'User', 'x-user-rights': JSON.stringify(['sale.add']) };

  const routes = [
    '/api/reports/product-master',
    '/api/reports/active-employees',
    '/api/reports/all-employees',
    '/api/reports/employee-job-history/E001',
  ];

  for (const path of routes) {
    const unauth = await requestApp(app, { path });
    assert.equal(unauth.status, 401);

    const forbidden = await requestApp(app, { path, headers: userNoRights });
    assert.equal(forbidden.status, 403);

    const ok = await requestApp(app, { path, headers: adminHeaders });
    assert.equal(ok.status, 200);
    assert.ok(ok.body.reportTitle);
    assert.ok(ok.body.generatedAt);
    assert.equal(ok.body.total, 1);
    assert.equal(ok.body.rows.length, 1);
  }

  // RA 10173: report.emp_job_history without jobhistory.view must be 403
  const missingJobHistoryView = {
    'x-user-id': '5',
    'x-user-role': 'User',
    'x-user-rights': JSON.stringify(['report.emp_job_history']),
  };
  const ra10173Res = await requestApp(app, {
    path: '/api/reports/employee-job-history/E001',
    headers: missingJobHistoryView,
  });
  assert.equal(ra10173Res.status, 403);
});
