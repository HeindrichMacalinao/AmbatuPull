'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('Next API proxy authenticates requests and protects user administration', () => {
  const proxy = read('src/proxy.ts');
  assert.match(proxy, /getAuthenticatedUser\(request\)/);
  assert.match(proxy, /headers\.set\('x-user-role', user\.role\)/);
  assert.match(proxy, /userManagementPath && !isAdmin && !selfRightsRead/);
  assert.match(proxy, /pathname\.startsWith\('\/api\/admin\/'\) && user\.role !== 'Superadmin'/);
});

test('dashboard uses the server session and does not expose role simulation to users', () => {
  const dashboard = read('src/app/dashboard/page.tsx');
  const usersPage = read('src/app/users/page.tsx');
  assert.match(dashboard, /fetch\('\/api\/auth\/session'/);
  assert.doesNotMatch(dashboard, /Simulate role perspective|View As:/);
  assert.match(dashboard, /tab\.id !== 'users'.*currentUser\?\.role === 'Admin'/);
  assert.match(usersPage, /Checking administrator access/);
});

test('sales overview opens receipts and reserves its transaction number before submit', () => {
  const dashboard = read('src/app/dashboard/page.tsx');
  const sales = read('src/components/SalesManagement.tsx');
  assert.match(dashboard, /setSalesView\('receipts'\); setActiveTab\('sales'\)/);
  assert.match(sales, /fetch\("\/api\/sales\/next-number"/);
  assert.match(sales, /JSON\.stringify\(\{ salesDate, custNo, empNo, transNo: transactionNumber \}\)/);
  assert.match(sales, /fetch\("\/api\/payments"/);
  assert.match(sales, /salesCounts/);
});

test('product price changes remain chronological and HR tables have no action column', () => {
  const prices = read('src/components/PriceHistoryModal.tsx');
  assert.match(prices, /'Price', 'History'/);
  assert.match(prices, /Update Price/);
  assert.doesNotMatch(prices, /onClick=\{\(\) => openForm\('edit', price\)\}/);

  for (const component of ['EmployeeManagement.tsx', 'JobManagement.tsx', 'DepartmentManagement.tsx']) {
    assert.doesNotMatch(read(`src/components/${component}`), />ACTIONS<\/th>/);
  }
});

test('Supabase migration removes the unit check and provisions safe sale transitions', () => {
  const migration = read('supabase/migrations/20261210_019_crud_lifecycle_and_sale_numbers.sql');
  assert.match(migration, /conname IN \('unit_ck', 'chk_product_unit'\)/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.next_sales_transno/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.soft_delete_sale/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.restore_sale/);
});

test('payment cleanup permits deactivation but still validates active payments', () => {
  const migration = read('supabase/migrations/20261210_020_allow_payment_deactivation_for_inactive_sale.sql');
  assert.match(migration, /IF NEW\."status" = 'Active' THEN\s+SELECT "status" INTO v_sale_status/);
  assert.match(migration, /Cannot record or activate payment against an inactive or missing sale/);
  assert.match(migration, /Overpayment rejected: active payments exceed transaction total/);
  assert.doesNotMatch(migration, /DROP TRIGGER|DROP TABLE|DELETE FROM/);
});

test('Supabase migration normalizes the legacy receipt-number column without replacing data', () => {
  const migration = read('supabase/migrations/20261210_021_normalize_payment_receipt_number_case.sql');
  assert.match(migration, /column_name = 'ORNo'/);
  assert.match(migration, /column_name = 'orNo'/);
  assert.match(migration, /RENAME COLUMN "orNo" TO "ORNo"/);
  assert.match(migration, /NOTIFY pgrst, 'reload schema'/);
  assert.doesNotMatch(migration, /DROP TABLE|DELETE FROM/);
});

test('Supabase payment reads and sale deletion use the lowercase lifecycle tables', () => {
  const dataAccess = read('src/lib/erp-db.ts');
  const migration = read('supabase/migrations/20261210_022_align_payment_lifecycle_with_lowercase_schema.sql');
  assert.match(dataAccess, /\.from\('payment'\)[\s\S]*?select\('orno, paydate, amount, transno, is_deleted, stamp'\)/);
  assert.doesNotMatch(dataAccess, /\.from\('PAYMENT'\)/);
  assert.match(migration, /UPDATE public\.salesdetail[\s\S]*?SET is_deleted = true/);
  assert.match(migration, /UPDATE public\.payment[\s\S]*?SET is_deleted = true/);
  assert.match(migration, /UPDATE public\.sales AS sale[\s\S]*?SET is_deleted = true/);
  assert.match(migration, /ON CONFLICT \(orno\) DO NOTHING/);
  assert.doesNotMatch(migration, /ALTER TABLE .*ALTER COLUMN stamp TYPE/);
});
