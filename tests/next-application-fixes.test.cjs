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
  assert.match(dashboard, /Sprint 4 Acceptance · Sprints 1–3 Delivered/);
  for (const sprint of [1, 2, 3, 4]) assert.match(dashboard, new RegExp(`Sprint ${sprint}:`));
  assert.doesNotMatch(dashboard, /Simulate role perspective|View As:/);
  assert.match(dashboard, /tab\.id !== 'users'.*currentUser\?\.role === 'Admin'/);
  assert.match(usersPage, /Checking administrator access/);
});

test('production data access fails closed without PostgreSQL instead of falling back to SQLite', () => {
  const dataAccess = read('src/lib/erp-db.ts');
  const dashboard = read('src/app/dashboard/page.tsx');
  assert.match(dataAccess, /if \(process\.env\.NODE_ENV === 'production'\) \{\s*throw Object\.assign\([\s\S]*?SQLite is disabled for production; application data must use PostgreSQL\.[\s\S]*?status: 503/);
  assert.match(dataAccess, /Production requires Supabase PostgreSQL; SQLite is available only in local development and tests\./);
  assert.match(dashboard, /Production application data uses Supabase PostgreSQL/);
  assert.doesNotMatch(dashboard, /Hope Unified SQLite Engine|automatic Supabase Cloud PostgreSQL sync|Dual-Mode Supabase Cloud Sync/);
});

test('audit filter options query Supabase in production instead of opening SQLite', () => {
  const dataAccess = read('src/lib/erp-db.ts');
  const filterOptions = dataAccess.slice(dataAccess.indexOf('export async function getAuditFilterOptions'));
  assert.match(filterOptions, /if \(isSupabaseConfigured\(\)\)[\s\S]*?from\('v_audit_log_viewer'\)[\s\S]*?select\('module_table'\)[\s\S]*?new Set/);
  assert.match(filterOptions, /Audit log filter options query failed/);
  assert.match(filterOptions, /const db = getSqliteDb\(\)/);
});

test('sales overview opens receipts and reserves its transaction number before submit', () => {
  const dashboard = read('src/app/dashboard/page.tsx');
  const sales = read('src/components/SalesManagement.tsx');
  assert.match(dashboard, /setSalesView\('receipts'\); setActiveTab\('sales'\)/);
  assert.match(dashboard, /activeRole === 'Admin' \|\| activeRole === 'Superadmin'\) && <button/);
  assert.match(dashboard, /!rightsLoading && !canUseSales/);
  assert.match(sales, /fetch\("\/api\/sales\/next-number"/);
  assert.match(sales, /JSON\.stringify\(\{ salesDate, custNo, empNo, transNo: transactionNumber \}\)/);
  assert.match(sales, /fetch\("\/api\/payments"/);
  assert.match(sales, /salesCounts/);
});

test('product price changes remain chronological and HR tables have no action column', () => {
  const prices = read('src/components/PriceHistoryModal.tsx');
  const products = read('src/components/ProductManagement.tsx');
  assert.match(prices, /'Price', 'History'/);
  assert.match(prices, /Update Price/);
  assert.match(prices, /priceView === 'Price'[\s\S]*?prices\.filter\(\(price\) => price\.effDate <= todayInManila\)\.slice\(0, 1\)/);
  assert.doesNotMatch(prices, /Delete|ACTIONS/);
  assert.doesNotMatch(products, />MANAGE<\/th>/);
  assert.match(products, /Product code is limited to 5 characters/);
  assert.match(products, /formMode === 'add' && prodCode\.trim\(\)\.length > 5/);
  assert.doesNotMatch(prices, /onClick=\{\(\) => openForm\('edit', price\)\}/);

  const customers = read('src/components/CustomerManagement.tsx');
  assert.doesNotMatch(customers, />ACTIONS<\/th>/);
  assert.match(customers, /openEdit\(customer\)/);

  for (const component of ['EmployeeManagement.tsx', 'JobManagement.tsx', 'DepartmentManagement.tsx']) {
    assert.doesNotMatch(read(`src/components/${component}`), />ACTIONS<\/th>/);
  }
});

test('PostgreSQL Part 2 migration widens legacy fields and restores the audit viewer', () => {
  const migration = read('supabase/migrations/20261210_023_part2_postgresql_fixes.sql');
  const createProduct = read('src/app/api/products/route.ts');
  assert.match(migration, /ALTER TABLE public\.customer ALTER COLUMN payterm TYPE varchar\(20\)/);
  assert.match(migration, /ALTER TABLE public\.product ALTER COLUMN unit TYPE varchar\(20\)/);
  assert.match(migration, /DROP TRIGGER product_bu_check ON public\.product/);
  assert.match(migration, /CREATE VIEW public\.v_audit_log_viewer/);
  assert.match(migration, /column_name IN \('id', 'audit_id'\)/);
  assert.match(migration, /column_name IN \('timestamp', 'action_at', 'created_at'\)/);
  assert.match(migration, /column_name IN \('actor', 'performedBy', 'performed_by', 'action_by'\)/);
  assert.doesNotMatch(migration, /al\.id AS audit_id/);
  assert.match(migration, /GRANT SELECT ON public\.v_audit_log_viewer TO service_role/);
  assert.match(createProduct, /trimmedCode\.length > 5/);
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
