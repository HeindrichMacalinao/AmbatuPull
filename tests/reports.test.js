'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { validateDateRange, validateTopN } = require('../src/db/reportParams.cjs');

const root = path.join(__dirname, '..');
const migrationFiles = [
  'migrations/001_init_core_schema.sql',
  'migrations/008_active_hr_views_indexes.sql',
  'migrations/012_sales_pricing_views.sql',
  'migrations/013_payment_ledger_balance.sql',
  'migrations/014_executive_bi_report_indexes.sql',
];

function createReportDatabase() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const migration of migrationFiles) {
    db.exec(fs.readFileSync(path.join(root, migration), 'utf8'));
  }

  db.exec(`
    INSERT INTO CUSTOMER(custNo, custName, status, stamp) VALUES
      ('C-RPT1', 'Alpha Customer', 'Active', 'S4-TST-03'),
      ('C-RPT2', 'Beta Customer', 'Inactive', 'S4-TST-03');
    INSERT INTO EMPLOYEE(empNo, lastName, firstName, hireDate, sepDate, status, stamp) VALUES
      ('E-RPT1', 'Able', 'Alice', '2020-01-01', NULL, 'Active', 'S4-TST-03'),
      ('E-RPT2', 'Baker', 'Bob', '2021-01-01', '2025-01-01', 'Active', 'S4-TST-03'),
      ('E-RPT3', 'Clark', 'Carol', '2022-01-01', NULL, 'Inactive', 'S4-TST-03');
    INSERT INTO PRODUCT(prodCode, description, unit, status, stamp) VALUES
      ('P-RPT1', 'Active Product', 'pcs', 'Active', 'S4-TST-03'),
      ('P-RPT2', 'Inactive Product', 'pcs', 'Inactive', 'S4-TST-03');
    INSERT INTO PRICEHIST(prodCode, effDate, unitPrice, status, stamp) VALUES
      ('P-RPT1', '2026-01-01', 10, 'Active', 'S4-TST-03'),
      ('P-RPT1', '2026-02-01', 20, 'Active', 'S4-TST-03');
    INSERT INTO JOBHISTORY(empNo, jobCode, effDate, salary, deptCode, status, stamp) VALUES
      ('E-RPT1', 'DEV_LEAD', '2021-01-01', 50000, 'IT', 'Active', 'S4-TST-03'),
      ('E-RPT1', 'MGR_SALES', '2024-01-01', 65000, 'SALES', 'Inactive', 'S4-TST-03');
    INSERT INTO SALES(transNo, salesDate, custNo, empNo, status, stamp) VALUES
      ('T-RPT1', '2026-01-31', 'C-RPT1', 'E-RPT1', 'Active', 'S4-TST-03'),
      ('T-RPT2', '2026-02-01 23:59:59', 'C-RPT2', 'E-RPT1', 'Active', 'S4-TST-03'),
      ('T-RPT3', '2026-02-02', 'C-RPT1', 'E-RPT1', 'Active', 'S4-TST-03'),
      ('T-RPT4', '2026-02-01', 'C-RPT1', 'E-RPT1', 'Inactive', 'S4-TST-03');
    INSERT INTO SALESDETAIL(transNo, prodCode, quantity, status, stamp) VALUES
      ('T-RPT1', 'P-RPT1', 2, 'Active', 'S4-TST-03'),
      ('T-RPT1', 'P-RPT2', 1, 'Active', 'S4-TST-03'),
      ('T-RPT2', 'P-RPT1', 1, 'Active', 'S4-TST-03'),
      ('T-RPT3', 'P-RPT1', 5, 'Active', 'S4-TST-03'),
      ('T-RPT4', 'P-RPT1', 10, 'Active', 'S4-TST-03');
  `);
  return db;
}

function runReport(db, file, params = {}) {
  const sql = fs.readFileSync(path.join(root, 'db/reports/sqlite', file), 'utf8');
  return db.prepare(sql).all(params);
}

test('all seven BI report queries return expected fixture records', (t) => {
  const db = createReportDatabase();
  t.after(() => db.close());

  const productMaster = runReport(db, '02_product_master_list.sql', {
    as_of_date: '2026-01-31',
  });
  const activeProduct = productMaster.find((row) => row.prodCode === 'P-RPT1');
  assert.ok(activeProduct);
  assert.equal(productMaster.some((row) => row.prodCode === 'P-RPT2'), false);
  assert.equal(activeProduct.currentUnitPrice, 10);
  assert.equal(activeProduct.currentPriceEffDate, '2026-01-01');

  const activeEmployees = runReport(db, '04_active_employees.sql');
  assert.equal(activeEmployees.some((row) => row.empNo === 'E-RPT1'), true);
  assert.equal(activeEmployees.some((row) => ['E-RPT2', 'E-RPT3'].includes(row.empNo)), false);

  const allEmployees = runReport(db, '05_all_employees.sql');
  assert.deepEqual(
    allEmployees.map((row) => row.empNo).filter((empNo) => empNo.startsWith('E-RPT')),
    ['E-RPT1', 'E-RPT2', 'E-RPT3']
  );

  const jobHistory = runReport(db, '06_employee_job_history.sql', { emp_no: 'E-RPT1' });
  assert.deepEqual(jobHistory.map((row) => row.effDate), ['2021-01-01', '2024-01-01']);
  assert.equal(jobHistory[1].historyStatus, 'Inactive');
  assert.equal(jobHistory[1].salary, 65000);

  const range = { start_date: '2026-01-31', end_date: '2026-02-01', top_n: 100n };
  const customers = runReport(db, '01_top_customers.sql', range);
  const products = runReport(db, '03_top_products.sql', range);
  const sales = runReport(db, '07_top_sales.sql', range);

  assert.deepEqual(customers.map((row) => row.custNo), ['C-RPT1', 'C-RPT2']);
  assert.deepEqual(sales.map((row) => row.transNo), ['T-RPT1', 'T-RPT2']);
  assert.equal(sales[1].salesDate, '2026-02-01 23:59:59');
  assert.equal(products.find((row) => row.prodCode === 'P-RPT1').totalQuantity, 3);
  assert.equal(products.find((row) => row.prodCode === 'P-RPT2').missingPriceLineCount, 1);

  const customerSales = customers.reduce((sum, row) => sum + row.salesAmount, 0);
  const productSales = products.reduce((sum, row) => sum + row.salesAmount, 0);
  const activeSalesTotal = db
    .prepare(
      "SELECT SUM(transactionTotal) AS total FROM v_sales_summary WHERE salesDate >= ? AND salesDate < date(?, '+1 day')"
    )
    .get(range.start_date, range.end_date).total;
  assert.equal(customerSales, 40);
  assert.equal(productSales, customerSales);
  assert.equal(activeSalesTotal, customerSales);

  for (const report of [
    '01_top_customers.sql',
    '03_top_products.sql',
    '07_top_sales.sql',
  ]) {
    const topOne = runReport(db, report, { ...range, top_n: 1n });
    assert.equal(topOne.length, 1, `${report} must honor Top N = 1`);
  }

  const oneDaySales = runReport(db, '07_top_sales.sql', {
    start_date: '2026-02-01',
    end_date: '2026-02-01',
    top_n: 100n,
  });
  assert.deepEqual(oneDaySales.map((row) => row.transNo), ['T-RPT2']);
});

test('analytics filters accept inclusive date boundaries and Top N limits', () => {
  assert.deepEqual(validateDateRange('2026-02-01', '2026-02-01'), {
    start_date: '2026-02-01',
    end_date: '2026-02-01',
  });
  assert.equal(validateTopN(1), 1);
  assert.equal(validateTopN('100'), 100);
  assert.throws(() => validateDateRange('2026-02-02', '2026-02-01'), /on or before/);
  assert.throws(() => validateTopN(0), /topN must be an integer/);
  assert.throws(() => validateTopN(101), /topN must be an integer/);
});

test('Print and Save as PDF controls invoke browser print with print-only layout', () => {
  const component = fs.readFileSync(
    path.join(root, 'src/components/ReportsManagement.tsx'),
    'utf8'
  );
  const exportButtons = component.match(/\{canExportAndPrint && <button[\s\S]*?<\/button>\}/g);

  assert.equal(exportButtons?.length, 2);
  assert.match(exportButtons[0], /onClick=\{\(\) => window\.print\(\)\}/);
  assert.match(exportButtons[0], />[\s\S]*Print[\s\S]*<\/button>/);
  assert.match(exportButtons[1], /onClick=\{\(\) => window\.print\(\)\}/);
  assert.match(exportButtons[1], />[\s\S]*Save as PDF[\s\S]*<\/button>/);
  assert.match(component, /@media print/);
  assert.match(component, /\.reports-no-print\s*\{\s*display:\s*none\s*!important;/);
  assert.match(component, /\.reports-print-root,\s*\.reports-print-root \*/);
});
