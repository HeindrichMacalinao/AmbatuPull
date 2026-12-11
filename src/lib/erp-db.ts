'use strict';

import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { DatabaseSync } from 'node:sqlite';
import { getAdminClient } from '@/lib/supabase/admin';
import { sendPasswordResetEmail, EmailDeliveryError } from '@/lib/email';
import type { AppUser, RoleName } from '@/types/erp';

// ------------------------------------------------------------------------------
// 1. PostgreSQL & Supabase Availability Helpers
// ------------------------------------------------------------------------------
let pgPoolInstance: Pool | null = null;

export function isPostgresConfigured(): boolean {
  const rawUrl = process.env.DATABASE_URL?.trim().replace(/^["']|["']$/g, '') || '';
  if (rawUrl && !rawUrl.includes('[YOUR-PASSWORD]') && !rawUrl.includes('[YOUR-PROJECT-REF]')) {
    return true;
  }
  const pgHost = process.env.PGHOST || process.env.DB_HOST;
  return Boolean(pgHost && pgHost.trim() !== '');
}

export function getPgPool(): Pool {
  if (!pgPoolInstance) {
    const connectionString = process.env.DATABASE_URL?.trim().replace(/^["']|["']$/g, '');
    pgPoolInstance = connectionString
      ? new Pool({
          connectionString,
          ssl: connectionString.includes('localhost') || connectionString.includes('127.0.0.1')
            ? false
            : { rejectUnauthorized: false },
          max: 10,
          idleTimeoutMillis: 30000,
          connectionTimeoutMillis: 5000,
        })
      : new Pool({
          host: process.env.DB_HOST || process.env.PGHOST || 'localhost',
          port: Number(process.env.DB_PORT || process.env.PGPORT || 5432),
          user: process.env.DB_USER || process.env.PGUSER || 'erp_user',
          password: process.env.DB_PASS || process.env.DB_PASSWORD || process.env.PGPASSWORD || '',
          database: process.env.DB_NAME || process.env.PGDATABASE || 'erp_db',
          max: 10,
          idleTimeoutMillis: 30000,
          connectionTimeoutMillis: 5000,
        });
  }
  return pgPoolInstance;
}

export function isSupabaseConfigured(): boolean {
  const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const url = rawUrl ? rawUrl.trim().replace(/^["']|["']$/g, '') : '';
  const rawKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_KEY;
  const key = rawKey ? rawKey.trim().replace(/^["']|["']$/g, '') : '';
  if (!url || !key) return false;
  if (url.includes('placeholder') || url.includes('your-project')) return false;
  return true;
}

function requireSupabaseClient() {
  if (!isSupabaseConfigured()) {
    throw Object.assign(new Error('PostgreSQL is not configured. Configure the Supabase URL and service role key.'), {
      status: 503,
    });
  }
  return getAdminClient();
}

function mapStatus(isDeleted: unknown): 'Active' | 'Inactive' {
  return isDeleted === true ? 'Inactive' : 'Active';
}

function throwSupabaseWriteError(error: { code?: string; message: string }): never {
  if (error.code === '23505') {
    throw Object.assign(new Error(error.message), { status: 409 });
  }
  if (error.code === '23503' || error.code === '23514') {
    throw Object.assign(new Error(error.message), { status: 409 });
  }
  throw new Error(error.message);
}

async function setSupabaseDeletedState(
  table: string,
  key: Record<string, string>,
  isDeleted: boolean,
  actor: string
) {
  const supabase = requireSupabaseClient();
  let update = supabase
    .from(table)
    .update({
      is_deleted: isDeleted,
      stamp: formatJobStamp(isDeleted ? 'DELETED' : 'RESTORED', actor),
    })
    .eq('is_deleted', !isDeleted);
  for (const [column, value] of Object.entries(key)) update = update.eq(column, value);

  const { data, error } = await update.select('*').maybeSingle();
  if (error) throwSupabaseWriteError(error);
  if (data) return data;

  let lookup = supabase.from(table).select('*');
  for (const [column, value] of Object.entries(key)) lookup = lookup.eq(column, value);
  const { data: existing, error: lookupError } = await lookup.maybeSingle();
  if (lookupError) throw new Error(lookupError.message);
  if (!existing) throw Object.assign(new Error(`${table} record not found`), { status: 404 });
  throw Object.assign(
    new Error(`${table} record is already ${isDeleted ? 'inactive' : 'active'}`),
    { status: 400 }
  );
}

async function getSupabasePriceAsOf(supabase: ReturnType<typeof getAdminClient>, prodCode: string, asOfDate: string) {
  const { data, error } = await supabase
    .from('pricehist')
    .select('unitprice')
    .eq('prodcode', prodCode)
    .eq('is_deleted', false)
    .lte('effdate', asOfDate)
    .order('effdate', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Price lookup failed: ${error.message}`);
  return data ? Number(data.unitprice) : null;
}

async function getSupabaseSaleBalance(
  supabase: ReturnType<typeof getAdminClient>,
  transNo: string,
  salesDate: string
) {
  const [
    { data: details, error: detailError },
    { data: payments, error: paymentError },
  ] = await Promise.all([
    supabase
      .from('salesdetail')
      .select('prodcode, quantity')
      .eq('transno', transNo)
      .eq('is_deleted', false),
    supabase.from('payment').select('amount').eq('transno', transNo).eq('is_deleted', false),
  ]);
  if (detailError) throw new Error(`Sale detail balance query failed: ${detailError.message}`);
  if (paymentError) throw new Error(`Payment balance query failed: ${paymentError.message}`);
  let totalAmount = 0;
  for (const detail of details || []) {
    const price = await getSupabasePriceAsOf(supabase, detail.prodcode, salesDate);
    totalAmount += Number(detail.quantity || 0) * (price || 0);
  }
  const totalPaid = (payments || []).reduce((sum: number, payment: any) => sum + Number(payment.amount || 0), 0);
  totalAmount = Math.round(totalAmount * 100) / 100;
  const roundedPaid = Math.round(totalPaid * 100) / 100;
  return {
    totalAmount,
    totalPaid: roundedPaid,
    remainingBalance: Math.round((totalAmount - roundedPaid) * 100) / 100,
  };
}

// ------------------------------------------------------------------------------
// 2. Local SQLite Engine Setup (HopeERP.db) + S1-DBA-06 Audit Trigger Registration
// ------------------------------------------------------------------------------
let sqliteDbInstance: DatabaseSync | null = null;
let currentAuditActor = 'system';

export function setAuditActor(actor: string) {
  currentAuditActor = actor || 'system';
}

function throwSqliteTriggerConflict(error: unknown): never {
  if (error instanceof Error && 'errcode' in error && error.errcode === 1811) {
    throw Object.assign(error, { status: 409 });
  }
  throw error;
}

export function getSqliteDb(): DatabaseSync {
  if (process.env.NODE_ENV === 'production') {
    throw Object.assign(
      new Error('SQLite is disabled for production; application data must use PostgreSQL.'),
      { status: 503 }
    );
  }
  if (!sqliteDbInstance) {
    const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
    let targetPath = path.resolve(process.cwd(), 'HopeERP.db');

    // In serverless environments (e.g. Vercel), process.cwd() is read-only (/var/task).
    // Copy template HopeERP.db to os.tmpdir() (/tmp) where writes and WAL are permitted.
    if (isServerless) {
      const tmpPath = path.join(os.tmpdir(), 'HopeERP.db');
      try {
        if (!fs.existsSync(tmpPath) && fs.existsSync(targetPath)) {
          fs.copyFileSync(targetPath, tmpPath);
        }
        targetPath = tmpPath;
      } catch (e) {
        console.warn('[erp-db] Notice copying DB to temp directory:', e);
      }
    }

    try {
      const dir = path.dirname(targetPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      sqliteDbInstance = new DatabaseSync(targetPath);
      sqliteDbInstance.exec('PRAGMA foreign_keys = ON;');
      try {
        sqliteDbInstance.exec('PRAGMA journal_mode = WAL;');
      } catch {
        sqliteDbInstance.exec('PRAGMA journal_mode = MEMORY;');
      }

      // Register custom SQLite function required by S1-DBA-06 triggers
      sqliteDbInstance.function('audit_user', { deterministic: false }, () => {
        return currentAuditActor || 'system';
      });
    } catch (err: any) {
      console.warn(
        `[erp-db] Could not open database at ${targetPath}, falling back to in-memory store:`,
        err?.message || err
      );
      // Absolute fail-safe: in-memory DB so it NEVER crashes with "unable to open database file"
      sqliteDbInstance = new DatabaseSync(':memory:');
      sqliteDbInstance.exec('PRAGMA foreign_keys = ON;');
      sqliteDbInstance.function('audit_user', { deterministic: false }, () => {
        return currentAuditActor || 'system';
      });
      isInitialized = false;
    }
  }
  return sqliteDbInstance;
}

// ------------------------------------------------------------------------------
// 3. 36 Granular Rights Catalog (Student Guide §3.8 Parity)
// ------------------------------------------------------------------------------
export const ALL_36_RIGHTS = [
  // Customer (3)
  { rightCode: 'customer.add', moduleCode: 'customer', moduleName: 'Customer Management', description: 'Create new customer records' },
  { rightCode: 'customer.edit', moduleCode: 'customer', moduleName: 'Customer Management', description: 'Modify existing customer profiles and credit terms' },
  { rightCode: 'customer.delete', moduleCode: 'customer', moduleName: 'Customer Management', description: 'Soft delete customer records (status = Inactive)' },
  // Product & Pricing (6)
  { rightCode: 'product.add', moduleCode: 'product', moduleName: 'Product & Pricing Catalog', description: 'Add new products and SKUs' },
  { rightCode: 'product.edit', moduleCode: 'product', moduleName: 'Product & Pricing Catalog', description: 'Edit product specifications and units' },
  { rightCode: 'product.delete', moduleCode: 'product', moduleName: 'Product & Pricing Catalog', description: 'Archive or deactivate products' },
  { rightCode: 'price.add', moduleCode: 'product', moduleName: 'Product & Pricing Catalog', description: 'Set new effective price points' },
  { rightCode: 'price.edit', moduleCode: 'product', moduleName: 'Product & Pricing Catalog', description: 'Adjust historical pricing schedules' },
  { rightCode: 'price.delete', moduleCode: 'product', moduleName: 'Product & Pricing Catalog', description: 'Remove invalid price records' },
  // Human Resources (13)
  { rightCode: 'dept.add', moduleCode: 'human_resources', moduleName: 'Human Resources & Payroll', description: 'Create operational departments' },
  { rightCode: 'dept.edit', moduleCode: 'human_resources', moduleName: 'Human Resources & Payroll', description: 'Modify department details' },
  { rightCode: 'dept.delete', moduleCode: 'human_resources', moduleName: 'Human Resources & Payroll', description: 'Deactivate departments' },
  { rightCode: 'job.add', moduleCode: 'human_resources', moduleName: 'Human Resources & Payroll', description: 'Define job positions' },
  { rightCode: 'job.edit', moduleCode: 'human_resources', moduleName: 'Human Resources & Payroll', description: 'Modify job descriptions and compensation bands' },
  { rightCode: 'job.delete', moduleCode: 'human_resources', moduleName: 'Human Resources & Payroll', description: 'Retire obsolete job titles' },
  { rightCode: 'emp.add', moduleCode: 'human_resources', moduleName: 'Human Resources & Payroll', description: 'Onboard new personnel' },
  { rightCode: 'emp.edit', moduleCode: 'human_resources', moduleName: 'Human Resources & Payroll', description: 'Update employee personal records' },
  { rightCode: 'emp.delete', moduleCode: 'human_resources', moduleName: 'Human Resources & Payroll', description: 'Record employee separation date' },
  { rightCode: 'jobhistory.view', moduleCode: 'human_resources', moduleName: 'Human Resources & Payroll', description: 'Inspect confidential salary and promotion timelines (RA 10173)' },
  { rightCode: 'jobhistory.add', moduleCode: 'human_resources', moduleName: 'Human Resources & Payroll', description: 'Record promotion or salary increments' },
  { rightCode: 'jobhistory.edit', moduleCode: 'human_resources', moduleName: 'Human Resources & Payroll', description: 'Correct employment history entries' },
  { rightCode: 'jobhistory.delete', moduleCode: 'human_resources', moduleName: 'Human Resources & Payroll', description: 'Remove erroneously entered timeline records' },
  // Sales & Distribution (7)
  { rightCode: 'sale.add', moduleCode: 'sales', moduleName: 'Sales & Distribution', description: 'Create sales orders and transactions' },
  { rightCode: 'sale.edit', moduleCode: 'sales', moduleName: 'Sales & Distribution', description: 'Modify unposted sales records' },
  { rightCode: 'sale.delete', moduleCode: 'sales', moduleName: 'Sales & Distribution', description: 'Cancel or soft delete sales orders' },
  { rightCode: 'saledetail.view', moduleCode: 'sales', moduleName: 'Sales & Distribution', description: 'Inspect itemized sales lines' },
  { rightCode: 'saledetail.add', moduleCode: 'sales', moduleName: 'Sales & Distribution', description: 'Add products to sale with date-effective pricing' },
  { rightCode: 'saledetail.edit', moduleCode: 'sales', moduleName: 'Sales & Distribution', description: 'Modify order line items' },
  { rightCode: 'saledetail.delete', moduleCode: 'sales', moduleName: 'Sales & Distribution', description: 'Remove line items from draft sales' },
  // Reports (7)
  { rightCode: 'report.top_customers', moduleCode: 'reports', moduleName: 'Business Intelligence & Reports', description: 'Generate Top Customers by gross revenue' },
  { rightCode: 'report.product_master', moduleCode: 'reports', moduleName: 'Business Intelligence & Reports', description: 'Export Master Product Directory' },
  { rightCode: 'report.top_products', moduleCode: 'reports', moduleName: 'Business Intelligence & Reports', description: 'Analyze best-selling products by quantity and revenue' },
  { rightCode: 'report.active_emp', moduleCode: 'reports', moduleName: 'Business Intelligence & Reports', description: 'Generate Active Employee Roster (unseparated)' },
  { rightCode: 'report.all_emp', moduleCode: 'reports', moduleName: 'Business Intelligence & Reports', description: 'Generate All Employees Roster (including separated)' },
  { rightCode: 'report.emp_job_history', moduleCode: 'reports', moduleName: 'Business Intelligence & Reports', description: 'Audit individual career timeline, rank, and compensation history' },
  { rightCode: 'report.top_sales', moduleCode: 'reports', moduleName: 'Business Intelligence & Reports', description: 'Review largest sales transactions in date range' },
];

// ------------------------------------------------------------------------------
// 4. Database Seeding & Initialization
// ------------------------------------------------------------------------------
let isInitialized = false;

export async function ensureDbInitialized(): Promise<void> {
  if (isInitialized) return;

  if (process.env.NODE_ENV === 'production' && !isSupabaseConfigured()) {
    throw Object.assign(
      new Error('Production requires Supabase PostgreSQL; SQLite is available only in local development and tests.'),
      { status: 503 }
    );
  }

  // When Supabase is configured, schemas and initial seeds are managed through Supabase migrations
  if (isSupabaseConfigured()) {
    isInitialized = true;
    return;
  }

  try {
    const db = getSqliteDb();
    setAuditActor('system');

    // Ensure core tables exist in case of empty or in-memory DB
    db.exec(`
      CREATE TABLE IF NOT EXISTS app_user (
        userId INTEGER PRIMARY KEY AUTOINCREMENT,
        firstName VARCHAR(50) NOT NULL,
        lastName VARCHAR(50) NOT NULL,
        email VARCHAR(100) NOT NULL UNIQUE,
        passwordHash VARCHAR(255) NOT NULL,
        role VARCHAR(20) NOT NULL DEFAULT 'User',
        isBlocked BOOLEAN NOT NULL DEFAULT 0,
        empNo VARCHAR(10),
        status VARCHAR(8) NOT NULL DEFAULT 'Active',
        stamp VARCHAR(80) NOT NULL DEFAULT 'SYSTEM_INIT',
        createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS password_reset_token (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        userId INTEGER NOT NULL,
        tokenHash VARCHAR(255) NOT NULL,
        expiresAt TIMESTAMP NOT NULL,
        isUsed BOOLEAN NOT NULL DEFAULT 0,
        createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        usedAt TIMESTAMP,
        FOREIGN KEY (userId) REFERENCES app_user(userId) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_reset_token_hash ON password_reset_token(tokenHash);
      CREATE TABLE IF NOT EXISTS user_permission (
        userId INTEGER NOT NULL,
        rightCode VARCHAR(50) NOT NULL,
        status VARCHAR(8) NOT NULL DEFAULT 'Active',
        stamp VARCHAR(80) NOT NULL DEFAULT 'SYSTEM_INIT',
        PRIMARY KEY (userId, rightCode)
      );
    `);

    // Ensure active customer & product views and indexes exist (S2-DBA-01)
    try {
      db.exec(`
        CREATE VIEW IF NOT EXISTS v_active_customer AS
        SELECT custNo, custName, address, payTerms, status, stamp
        FROM CUSTOMER
        WHERE status = 'Active';

        CREATE VIEW IF NOT EXISTS v_active_product AS
        SELECT prodCode, description, unit, status, stamp
        FROM PRODUCT
        WHERE status = 'Active';

        CREATE INDEX IF NOT EXISTS idx_customer_status_custname
          ON CUSTOMER(status, custName);

        CREATE INDEX IF NOT EXISTS idx_product_status_description
          ON PRODUCT(status, description);

        CREATE INDEX IF NOT EXISTS idx_pricehist_prodcode_effdate_status
          ON PRICEHIST(prodCode, effDate, status);
      `);
    } catch {
      // Ignored if base ERP tables are not yet loaded in test/memory mode
    }

    const userColumns = db.prepare('PRAGMA table_info(app_user)').all() as { name: string }[];
    if (!userColumns.some((column) => column.name === 'createdAt')) {
      db.exec('ALTER TABLE app_user ADD COLUMN createdAt TIMESTAMP');
    }

    // Check if app_user has any users
    const userCountRow = db.prepare('SELECT COUNT(*) as count FROM app_user').get() as { count?: number };
    if (!userCountRow || Number(userCountRow.count) === 0) {
      const defaultPasswordHash = bcrypt.hashSync('Admin@123456', 10);
      const qaPasswordHash = bcrypt.hashSync('QaPassword!123', 10);

      const seedUsers = [
        { firstName: 'Super', lastName: 'Admin', email: 'superadmin@hope-erp.local', role: 'Superadmin', hash: defaultPasswordHash, isBlocked: 0, empNo: null },
        { firstName: 'Operations', lastName: 'Admin', email: 'admin@hope-erp.local', role: 'Admin', hash: defaultPasswordHash, isBlocked: 0, empNo: null },
        { firstName: 'Standard', lastName: 'Staff', email: 'user@hope-erp.local', role: 'User', hash: defaultPasswordHash, isBlocked: 0, empNo: null },
        { firstName: 'QA', lastName: 'Superadmin', email: 'test_superadmin@hope.com', role: 'Superadmin', hash: qaPasswordHash, isBlocked: 0, empNo: null },
        { firstName: 'QA', lastName: 'Admin', email: 'test_admin@hope.com', role: 'Admin', hash: qaPasswordHash, isBlocked: 0, empNo: null },
        { firstName: 'QA', lastName: 'User', email: 'test_user@hope.com', role: 'User', hash: qaPasswordHash, isBlocked: 0, empNo: null },
        { firstName: 'QA', lastName: 'Blocked User', email: 'test_blocked@hope.com', role: 'User', hash: qaPasswordHash, isBlocked: 1, empNo: null },
      ];

      const insertUser = db.prepare(`
        INSERT INTO app_user (firstName, lastName, email, passwordHash, role, isBlocked, empNo, status, stamp)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'Active', ?)
      `);

      for (const u of seedUsers) {
        setAuditActor('system');
        insertUser.run(u.firstName, u.lastName, u.email.toLowerCase(), u.hash, u.role, u.isBlocked, u.empNo, 'CREATED system');
      }

      // Grant all 36 rights to Superadmin users
      const superadmins = db.prepare("SELECT userId FROM app_user WHERE role = 'Superadmin'").all() as { userId: number }[];
      const insertPerm = db.prepare(`
        INSERT OR IGNORE INTO user_permission (userId, rightCode, status, stamp)
        VALUES (?, ?, 'Active', 'SEEDED system')
      `);

      for (const sa of superadmins) {
        for (const r of ALL_36_RIGHTS) {
          insertPerm.run(sa.userId, r.rightCode);
        }
      }
    }
  } catch (err) {
    console.warn('[erp-db] SQLite initialization note:', err);
  }

  isInitialized = true;
}

// ------------------------------------------------------------------------------
// 5. User Data Access Operations
// ------------------------------------------------------------------------------

export interface UserRecord extends AppUser {
  passwordHash: string;
}

export async function getUserByEmail(email: string): Promise<UserRecord | null> {
  await ensureDbInitialized();
  const cleanEmail = String(email).trim().toLowerCase();

  if (isSupabaseConfigured()) {
    const { data, error } = await requireSupabaseClient()
      .from('app_user')
      .select('*')
      .ilike('email', cleanEmail)
      .maybeSingle();
    if (error) throw new Error(`User lookup failed: ${error.message}`);
    if (!data) return null;
    return {
      userId: Number(data.userId),
      firstName: data.firstName,
      lastName: data.lastName,
      email: data.email,
      role: data.role as RoleName,
      isBlocked: Boolean(data.isBlocked),
      empNo: data.empNo || undefined,
      status: data.status,
      stamp: data.stamp,
      createdAt: undefined,
      passwordHash: data.passwordHash,
    };
  }

  // 2. Query SQLite
  try {
    const db = getSqliteDb();
    const row = db.prepare('SELECT * FROM app_user WHERE LOWER(email) = ?').get(cleanEmail) as any;
    if (!row) return null;

    return {
      userId: Number(row.userId),
      firstName: row.firstName,
      lastName: row.lastName,
      email: row.email,
      role: row.role as RoleName,
      isBlocked: Boolean(row.isBlocked === 1 || row.isBlocked === true),
      empNo: row.empNo || undefined,
      status: row.status,
      stamp: row.stamp,
      createdAt: row.createdAt || undefined,
      passwordHash: row.passwordHash,
    };
  } catch (err) {
    console.warn('[erp-db] SQLite getUserByEmail fallback:', err);
    return null;
  }
}

export async function getUserById(userId: number): Promise<AppUser | null> {
  await ensureDbInitialized();

  if (isSupabaseConfigured()) {
    const { data, error } = await requireSupabaseClient()
      .from('app_user')
      .select('userId, firstName, lastName, email, role, isBlocked, empNo, status, stamp')
      .eq('userId', userId)
      .maybeSingle();
    if (error) throw new Error(`User lookup failed: ${error.message}`);
    if (!data) return null;
    return {
      userId: Number(data.userId),
      firstName: data.firstName,
      lastName: data.lastName,
      email: data.email,
      role: data.role as RoleName,
      isBlocked: Boolean(data.isBlocked),
      empNo: data.empNo || undefined,
      status: data.status,
      stamp: data.stamp,
      createdAt: undefined,
    };
  }

  try {
    const db = getSqliteDb();
    const row = db.prepare('SELECT userId, firstName, lastName, email, role, isBlocked, empNo, status, stamp, createdAt FROM app_user WHERE userId = ?').get(userId) as any;
    if (!row) return null;

    return {
      userId: Number(row.userId),
      firstName: row.firstName,
      lastName: row.lastName,
      email: row.email,
      role: row.role as RoleName,
      isBlocked: Boolean(row.isBlocked === 1 || row.isBlocked === true),
      empNo: row.empNo || undefined,
      status: row.status,
      stamp: row.stamp,
      createdAt: row.createdAt || undefined,
    };
  } catch (err) {
    console.warn('[erp-db] SQLite getUserById fallback:', err);
    return null;
  }
}

export async function getUsers(filter?: { search?: string; role?: string }): Promise<AppUser[]> {
  await ensureDbInitialized();
  const search = filter?.search?.trim().toLowerCase();
  const role = filter?.role;

  // 0. Try direct PostgreSQL if configured
  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      const params: any[] = [];
      let sql = `SELECT "userId", "firstName", "lastName", email, role, "isBlocked", "empNo", status, stamp, "createdAt" FROM app_user WHERE status != 'Inactive'`;
      if (role && role !== 'all') {
        params.push(role);
        sql += ` AND role = $${params.length}`;
      }
      sql += ` ORDER BY "userId" DESC`;
      const { rows } = await pool.query(sql, params);
      let list: AppUser[] = rows.map((d: any) => ({
        userId: Number(d.userId ?? d.userid),
        firstName: d.firstName ?? d.firstname,
        lastName: d.lastName ?? d.lastname,
        email: d.email,
        role: d.role as RoleName,
        isBlocked: Boolean(d.isBlocked ?? d.isblocked),
        empNo: d.empNo ?? d.empno ?? undefined,
        status: d.status,
        stamp: d.stamp,
        createdAt: d.createdAt ?? d.createdat ?? undefined,
      }));
      if (search) {
        list = list.filter(
          (u) =>
            u.firstName.toLowerCase().includes(search) ||
            u.lastName.toLowerCase().includes(search) ||
            u.email.toLowerCase().includes(search) ||
            (u.empNo && u.empNo.toLowerCase().includes(search))
        );
      }
      return list;
    } catch (err: any) {
      console.warn('[erp-db] PostgreSQL getUsers notice:', err?.message || err);
    }
  }

  // 1. Try Supabase if configured (Primary)
  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    let query = supabase
      .from('app_user')
      .select('userId, firstName, lastName, email, role, isBlocked, empNo, status, stamp')
      .neq('status', 'Inactive')
      .order('userId', { ascending: false });
    if (role && role !== 'all') query = query.eq('role', role);
    const { data, error } = await query;
    if (error) throw new Error(`User list query failed: ${error.message}`);
    let list: AppUser[] = (data || []).map((row: any) => ({
      userId: Number(row.userId),
      firstName: row.firstName,
      lastName: row.lastName,
      email: row.email,
      role: row.role as RoleName,
      isBlocked: Boolean(row.isBlocked),
      empNo: row.empNo || undefined,
      status: row.status,
      stamp: row.stamp,
      createdAt: row.createdAt || row.created_at || undefined,
    }));
    if (search) {
      list = list.filter(
        (user) =>
          user.firstName.toLowerCase().includes(search) ||
          user.lastName.toLowerCase().includes(search) ||
          user.email.toLowerCase().includes(search)
      );
    }
    return list;
  }

  // 2. Query SQLite
  try {
    const db = getSqliteDb();
    let sql = "SELECT userId, firstName, lastName, email, role, isBlocked, empNo, status, stamp, createdAt FROM app_user WHERE status = 'Active'";
    const params: any[] = [];

    if (role && role !== 'all') {
      sql += ' AND role = ?';
      params.push(role);
    }
    sql += ' ORDER BY userId DESC';

    const rows = db.prepare(sql).all(...params) as any[];
    let list: AppUser[] = rows.map((r) => ({
      userId: Number(r.userId),
      firstName: r.firstName,
      lastName: r.lastName,
      email: r.email,
      role: r.role as RoleName,
      isBlocked: Boolean(r.isBlocked === 1 || r.isBlocked === true),
      empNo: r.empNo || undefined,
      status: r.status,
      stamp: r.stamp,
      createdAt: r.createdAt || r.created_at || undefined,
    }));

    if (search) {
      list = list.filter(
        (u) =>
          u.firstName.toLowerCase().includes(search) ||
          u.lastName.toLowerCase().includes(search) ||
          u.email.toLowerCase().includes(search)
      );
    }

    return list;
  } catch (err) {
    console.warn('[erp-db] SQLite getUsers fallback:', err);
    return [];
  }
}

export async function createUser(payload: {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  role?: RoleName;
  empNo?: string | null;
  actor?: string;
}): Promise<AppUser> {
  await ensureDbInitialized();

  const { firstName, lastName, email, password } = payload;
  const role: RoleName = payload.role || 'User';
  const empNo = payload.empNo || null;
  const actor = payload.actor || 'self';

  const cleanEmail = String(email).trim().toLowerCase();

  // Check email uniqueness
  const existing = await getUserByEmail(cleanEmail);
  if (existing) {
    const err = new Error('Email already registered');
    (err as any).status = 409;
    throw err;
  }

  const saltRounds = 10;
  const passwordHash = await bcrypt.hash(password, saltRounds);
  const createdAt = new Date().toISOString();

  // 0. Direct PostgreSQL Mode
  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      let rows: any[];
      try {
        const res = await pool.query(
          `INSERT INTO app_user ("firstName", "lastName", email, "passwordHash", role, "isBlocked", "empNo", status, stamp, "createdAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING "userId", "firstName", "lastName", email, role, "isBlocked", "empNo", status, stamp, "createdAt"`,
          [firstName.trim(), lastName.trim(), cleanEmail, passwordHash, role, false, empNo, 'Active', `CREATED ${actor}`, createdAt]
        );
        rows = res.rows;
      } catch (pgErr: any) {
        if (pgErr?.code === '42703' || pgErr?.message?.includes('createdAt')) {
          const fallbackRes = await pool.query(
            `INSERT INTO app_user ("firstName", "lastName", email, "passwordHash", role, "isBlocked", "empNo", status, stamp)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING "userId", "firstName", "lastName", email, role, "isBlocked", "empNo", status, stamp`,
            [firstName.trim(), lastName.trim(), cleanEmail, passwordHash, role, false, empNo, 'Active', `CREATED ${actor}`]
          );
          rows = fallbackRes.rows;
        } else {
          throw pgErr;
        }
      }
      const d = rows[0];
      return {
        userId: Number(d.userId ?? d.userid),
        firstName: d.firstName ?? d.firstname,
        lastName: d.lastName ?? d.lastname,
        email: d.email,
        role: d.role as RoleName,
        isBlocked: Boolean(d.isBlocked ?? d.isblocked),
        empNo: d.empNo ?? d.empno ?? undefined,
        status: d.status,
        stamp: d.stamp,
        createdAt: d.createdAt ?? d.createdat ?? createdAt,
      };
    } catch (err: any) {
      if (err?.code === '23505') {
        const dupErr = new Error('Email already registered');
        (dupErr as any).status = 409;
        throw dupErr;
      }
      if (err?.code === '23503') {
        const fkErr = new Error('Invalid Employee ID: employee does not exist');
        (fkErr as any).status = 400;
        throw fkErr;
      }
      console.warn('[erp-db] PostgreSQL createUser notice:', err?.message || err);
    }
  }

  // 1. Supabase Primary Mode
  if (isSupabaseConfigured()) {
    const supabase = getAdminClient();
    const initialRes = await supabase
      .from('app_user')
      .insert({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: cleanEmail,
        passwordHash,
        role,
        isBlocked: false,
        empNo,
        status: 'Active',
        stamp: `CREATED ${actor}`,
        createdAt,
      })
      .select('userId, firstName, lastName, email, role, isBlocked, empNo, status, stamp, createdAt')
      .single();

    let record: any = initialRes.data;
    let insertError = initialRes.error;

    // Fallback: if Supabase doesn't have the createdAt column, retry without createdAt
    if (insertError && (insertError.code === 'PGRST204' || insertError.message?.includes('createdAt'))) {
      console.warn('[erp-db] Retrying Supabase user insert without createdAt column...');
      const fallbackInsert = await supabase
        .from('app_user')
        .insert({
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          email: cleanEmail,
          passwordHash,
          role,
          isBlocked: false,
          empNo,
          status: 'Active',
          stamp: `CREATED ${actor}`,
        })
        .select('userId, firstName, lastName, email, role, isBlocked, empNo, status, stamp')
        .single();

      record = fallbackInsert.data;
      insertError = fallbackInsert.error;
    }

    if (insertError || !record) {
      if (
        insertError?.code === '23505' ||
        insertError?.message?.includes('duplicate key') ||
        insertError?.message?.includes('already exists')
      ) {
        const err = new Error('Email already registered');
        (err as any).status = 409;
        throw err;
      }
      console.error('[erp-db] Supabase user creation error:', insertError);
      throw new Error(insertError?.message || 'Failed to create user in Supabase');
    }

    const createdUser: AppUser = {
      userId: Number(record.userId),
      firstName: record.firstName,
      lastName: record.lastName,
      email: record.email,
      role: record.role as RoleName,
      isBlocked: Boolean(record.isBlocked),
      empNo: record.empNo || undefined,
      status: record.status,
      stamp: record.stamp,
      createdAt: record.createdAt || createdAt,
    };

    return createdUser;
  }

  // 2. Local SQLite Engine
  const db = getSqliteDb();
  setAuditActor(actor);

  const stmt = db.prepare(`
    INSERT INTO app_user (firstName, lastName, email, passwordHash, role, isBlocked, empNo, status, stamp, createdAt)
    VALUES (?, ?, ?, ?, ?, 0, ?, 'Active', ?, ?)
  `);
  const info = stmt.run(firstName.trim(), lastName.trim(), cleanEmail, passwordHash, role, empNo, `CREATED ${actor}`, createdAt);
  const newUserId = Number(info.lastInsertRowid);

  return {
    userId: newUserId,
    firstName: firstName.trim(),
    lastName: lastName.trim(),
    email: cleanEmail,
    role,
    isBlocked: false,
    empNo: empNo || undefined,
    status: 'Active',
    stamp: `CREATED ${actor}`,
    createdAt,
  };
}

export async function toggleUserBlock(userId: number, isBlocked: boolean, actor: string = 'admin'): Promise<AppUser> {
  await ensureDbInitialized();

  const user = await getUserById(userId);
  if (!user) {
    const err = new Error('User not found');
    (err as any).status = 404;
    throw err;
  }

  // 1. Supabase Mode
  if (isSupabaseConfigured()) {
    const supabase = getAdminClient();
    if (user.role === 'Superadmin' && isBlocked) {
      const { data, error: countError } = await supabase
        .from('app_user')
        .select('userId')
        .eq('role', 'Superadmin')
        .eq('status', 'Active')
        .eq('isBlocked', false);
      if (countError) throw new Error(`Superadmin safeguard check failed: ${countError.message}`);

      if (!data || data.length <= 1) {
        const err = new Error('Cannot block the last active Superadmin. System governance requires at least one active Superadmin.');
        (err as any).status = 403;
        throw err;
      }
    }

    const { error } = await supabase.from('app_user').update({ isBlocked }).eq('userId', userId);
    if (error) throw new Error(error.message);

    const refreshed = await getUserById(userId);
    return refreshed || { ...user, isBlocked };
  }

  // 2. SQLite Mode
  const db = getSqliteDb();
  setAuditActor(actor);

  // Last-Superadmin Safeguard Rule
  if (user.role === 'Superadmin' && isBlocked) {
    const countRow = db.prepare("SELECT COUNT(*) as count FROM app_user WHERE role = 'Superadmin' AND status = 'Active' AND isBlocked = 0").get() as { count: number };
    if (countRow.count <= 1) {
      const err = new Error('Cannot block the last active Superadmin. System governance requires at least one active Superadmin.');
      (err as any).status = 403;
      throw err;
    }
  }

  db.prepare('UPDATE app_user SET isBlocked = ? WHERE userId = ?').run(isBlocked ? 1 : 0, userId);

  const refreshed = await getUserById(userId);
  return refreshed || user;
}

export async function updateUserRole(userId: number, newRole: RoleName, actor: string = 'superadmin'): Promise<AppUser> {
  await ensureDbInitialized();

  const user = await getUserById(userId);
  if (!user) {
    const err = new Error('User not found');
    (err as any).status = 404;
    throw err;
  }

  // 1. Supabase Mode
  if (isSupabaseConfigured()) {
    const supabase = getAdminClient();
    if (user.role === 'Superadmin' && newRole !== 'Superadmin') {
      const { data, error: countError } = await supabase
        .from('app_user')
        .select('userId')
        .eq('role', 'Superadmin')
        .eq('status', 'Active')
        .eq('isBlocked', false);
      if (countError) throw new Error(`Superadmin safeguard check failed: ${countError.message}`);

      if (!data || data.length <= 1) {
        const err = new Error('Cannot demote the last remaining active Superadmin. System governance requires at least one active Superadmin.');
        (err as any).status = 403;
        throw err;
      }
    }

    const { error } = await supabase.from('app_user').update({ role: newRole }).eq('userId', userId);
    if (error) throw new Error(error.message);

    const refreshed = await getUserById(userId);
    return refreshed || { ...user, role: newRole };
  }

  // 2. SQLite Mode
  const db = getSqliteDb();
  setAuditActor(actor);

  // Last-Superadmin Safeguard Rule
  if (user.role === 'Superadmin' && newRole !== 'Superadmin') {
    const countRow = db.prepare("SELECT COUNT(*) as count FROM app_user WHERE role = 'Superadmin' AND status = 'Active' AND isBlocked = 0").get() as { count: number };
    if (countRow.count <= 1) {
      const err = new Error('Cannot demote the last remaining active Superadmin. System governance requires at least one active Superadmin.');
      (err as any).status = 403;
      throw err;
    }
  }

  db.prepare('UPDATE app_user SET role = ? WHERE userId = ?').run(newRole, userId);

  const refreshed = await getUserById(userId);
  return refreshed || user;
}

// ------------------------------------------------------------------------------
// 6. Rights & Permissions Management
// ------------------------------------------------------------------------------

export async function getUserGrantedRights(userId: number): Promise<string[]> {
  await ensureDbInitialized();
  const user = await getUserById(userId);
  if (!user) return [];

  // Superadmin unconditionally holds all 36 rights
  if (user.role === 'Superadmin') {
    return ALL_36_RIGHTS.map((r) => r.rightCode);
  }

  if (isSupabaseConfigured()) {
    const { data, error } = await requireSupabaseClient()
      .from('user_permission')
      .select('rightCode')
      .eq('userId', userId)
      .eq('status', 'Active');
    if (error) throw new Error(`Permission lookup failed: ${error.message}`);
    return (data || []).map((row: any) => row.rightCode);
  }

  try {
    const db = getSqliteDb();
    const rows = db.prepare("SELECT rightCode FROM user_permission WHERE userId = ? AND status = 'Active'").all(userId) as any[];
    return rows.map((r) => r.rightCode);
  } catch {
    return [];
  }
}

export async function setUserRights(userId: number, rights: string[], actor: string = 'admin'): Promise<string[]> {
  await ensureDbInitialized();

  const user = await getUserById(userId);
  if (!user) {
    const err = new Error('User not found');
    (err as any).status = 404;
    throw err;
  }

  // Filter to valid 36 right codes
  const validCodes = new Set(ALL_36_RIGHTS.map((r) => r.rightCode));
  const cleanRights = rights.filter((c) => validCodes.has(c));

  // 1. Supabase Mode
  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const { error: deleteError } = await supabase.from('user_permission').delete().eq('userId', userId);
    if (deleteError) throw new Error(`Permission update failed: ${deleteError.message}`);
    if (cleanRights.length > 0) {
      const rows = cleanRights.map((code) => ({
        userId,
        rightCode: code,
        status: 'Active',
        stamp: `RIGHTS_UPDATED ${actor}`,
      }));
      const { error } = await supabase.from('user_permission').insert(rows);
      if (error) throw new Error(`Permission update failed: ${error.message}`);
    }

    return cleanRights;
  }

  // 2. SQLite Mode
  const db = getSqliteDb();
  setAuditActor(actor);

  db.exec('BEGIN TRANSACTION;');
  try {
    db.prepare('DELETE FROM user_permission WHERE userId = ?').run(userId);
    const insertStmt = db.prepare(`
      INSERT INTO user_permission (userId, rightCode, status, stamp)
      VALUES (?, ?, 'Active', ?)
    `);
    for (const code of cleanRights) {
      insertStmt.run(userId, code, `RIGHTS_UPDATED ${actor}`);
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return cleanRights;
}

// ------------------------------------------------------------------------------
// 7. Dashboard Live Metrics & Security Health
// ------------------------------------------------------------------------------

export async function getDashboardMetrics(): Promise<{
  customersCount: number;
  productsCount: number;
  salesCount: number;
  totalRevenue: number;
  usersCount: number;
  supabaseConnected: boolean;
  activeProvider: string;
}> {
  await ensureDbInitialized();

  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const [custRes, prodRes, salesRes, payRes, userRes] = await Promise.all([
      supabase.from('customer').select('custno', { count: 'exact', head: true }).eq('is_deleted', false),
      supabase.from('product').select('prodcode', { count: 'exact', head: true }).eq('is_deleted', false),
      supabase.from('sales').select('transno', { count: 'exact', head: true }).eq('is_deleted', false),
      supabase.from('payment').select('amount').eq('is_deleted', false),
      supabase.from('app_user').select('userId', { count: 'exact', head: true }).eq('status', 'Active'),
    ]);
    for (const result of [custRes, prodRes, salesRes, payRes, userRes]) {
      if (result.error) throw new Error(`PostgreSQL dashboard metrics query failed: ${result.error.message}`);
    }
    const totalRevenue = (payRes.data || []).reduce(
      (sum: number, payment: any) => sum + Number(payment.amount || 0),
      0
    );
    return {
      customersCount: custRes.count ?? 0,
      productsCount: prodRes.count ?? 0,
      salesCount: salesRes.count ?? 0,
      totalRevenue: Math.round(totalRevenue * 100) / 100,
      usersCount: userRes.count ?? 0,
      supabaseConnected: true,
      activeProvider: 'Supabase Cloud (PostgreSQL)',
    };
  }

  try {
    const db = getSqliteDb();

    const custRow = db.prepare('SELECT COUNT(*) as count FROM v_active_customer').get() as any;
    const prodRow = db.prepare('SELECT COUNT(*) as count FROM v_active_product').get() as any;
    const salesRow = db.prepare("SELECT COUNT(*) as count FROM SALES WHERE status = 'Active'").get() as any;
    const payRow = db.prepare("SELECT SUM(amount) as total FROM PAYMENT WHERE status = 'Active'").get() as any;
    const userRow = db.prepare("SELECT COUNT(*) as count FROM app_user WHERE status = 'Active'").get() as any;

    return {
      customersCount: Number(custRow?.count || 0),
      productsCount: Number(prodRow?.count || 0),
      salesCount: Number(salesRow?.count || 0),
      totalRevenue: Number(payRow?.total || 0),
      usersCount: Number(userRow?.count || 0),
      supabaseConnected: false,
      activeProvider: 'Hope, Inc. Unified Relational Engine (SQLite)',
    };
  } catch (error) {
    console.error('[erp-db] SQLite dashboard metrics query failed:', error);
    throw error;
  }
}

// ------------------------------------------------------------------------------
// 8. Password Recovery Token Management (Dual-Driver: Supabase & SQLite)
// ------------------------------------------------------------------------------

export async function requestPasswordReset(email: string, customToken?: string): Promise<{ rawToken: string; user: UserRecord } | null> {
  await ensureDbInitialized();
  const user = await getUserByEmail(email);
  if (!user) return null; // Prevent email enumeration

  const rawToken = customToken || crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const { error: invalidateError } = await supabase
      .from('password_reset_token')
      .update({ isUsed: true })
      .eq('userId', user.userId);
    if (invalidateError) throw new Error(`Password reset token update failed: ${invalidateError.message}`);

    const { error: insertError } = await supabase.from('password_reset_token').insert({
      userId: user.userId,
      tokenHash,
      expiresAt,
      isUsed: false,
    });
    if (insertError) throw new Error(`Password reset token creation failed: ${insertError.message}`);
    return { rawToken, user };
  }

  const db = getSqliteDb();
  db.prepare('UPDATE password_reset_token SET isUsed = 1 WHERE userId = ?').run(user.userId);
  db.prepare(`
    INSERT INTO password_reset_token (userId, tokenHash, expiresAt, isUsed)
    VALUES (?, ?, ?, 0)
  `).run(user.userId, tokenHash, expiresAt);

  return { rawToken, user };
}

export async function completePasswordReset(token: string, newPassword: string, email?: string): Promise<boolean> {
  await ensureDbInitialized();
  const tokenHash = crypto.createHash('sha256').update(token.trim()).digest('hex');
  const nowIso = new Date().toISOString();
  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const { data, error } = await supabase
      .from('password_reset_token')
      .select('id, userId')
      .eq('tokenHash', tokenHash)
      .eq('isUsed', false)
      .gt('expiresAt', nowIso)
      .order('id', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`Password reset token lookup failed: ${error.message}`);
    if (!data) {
      const err = new Error('Invalid, expired, or already used password reset token');
      (err as any).status = 400;
      throw err;
    }

    const newHash = await bcrypt.hash(newPassword, 10);
    const { error: passwordError } = await supabase
      .from('app_user')
      .update({ passwordHash: newHash })
      .eq('userId', data.userId);
    if (passwordError) throw new Error(`Password update failed: ${passwordError.message}`);
    const { error: tokenError } = await supabase
      .from('password_reset_token')
      .update({ isUsed: true, usedAt: nowIso })
      .eq('id', data.id)
      .eq('isUsed', false);
    if (tokenError) throw new Error(`Password reset token update failed: ${tokenError.message}`);
    return true;
  }

  const db = getSqliteDb();
  const tokenRow = db.prepare(`
    SELECT * FROM password_reset_token
    WHERE tokenHash = ? AND isUsed = 0 AND expiresAt > datetime('now')
    ORDER BY id DESC LIMIT 1
  `).get(tokenHash) as any;
  if (!tokenRow) {
    const err = new Error('Invalid, expired, or already used password reset token');
    (err as any).status = 400;
    throw err;
  }
  const matchedUserId = Number(tokenRow.userId);
  const matchedTokenId = Number(tokenRow.id);
  const newHash = await bcrypt.hash(newPassword, 10);
  setAuditActor('self');
  db.prepare('UPDATE app_user SET passwordHash = ? WHERE userId = ?').run(newHash, matchedUserId);
  db.prepare("UPDATE password_reset_token SET isUsed = 1, usedAt = datetime('now') WHERE id = ?").run(matchedTokenId);
  return true;
}

export interface CustomerRecord {
  custNo: string;
  custName: string;
  address?: string | null;
  payTerms?: string | null;
  status?: string;
  stamp?: string;
}

export async function getCustomers({
  search,
  status,
  role = 'User',
}: {
  search?: string;
  status?: string;
  role?: string;
} = {}): Promise<CustomerRecord[]> {
  // Only recognized administrative roles may request inactive/all rows.
  const isUser = role !== 'Admin' && role !== 'Superadmin';
  if (isSupabaseConfigured()) {
  const supabase = requireSupabaseClient();
  let query = supabase
    .from('customer')
    .select('custno, custname, address, payterm, is_deleted, stamp')
    .order('custno', { ascending: true });

  const normalizedStatus = String(status || '').trim().toLowerCase();
  if (isUser || !['inactive', 'all'].includes(normalizedStatus)) {
    query = query.eq('is_deleted', false);
  } else if (normalizedStatus === 'inactive') {
    query = query.eq('is_deleted', true);
  }

  const { data, error } = await query;
  if (error) throw new Error(`Customer query failed: ${error.message}`);
  const rows = (data || []).filter((row: any) => {
    if (!search?.trim()) return true;
    const term = search.trim().toLowerCase();
    return [row.custno, row.custname, row.address]
      .some((value) => String(value || '').toLowerCase().includes(term));
  });

  return rows.map((row: any) => {
    const customer = {
      custNo: row.custno,
      custName: row.custname,
      address: row.address,
      payTerms: row.payterm,
    };
    return isUser ? customer : { ...customer, status: mapStatus(row.is_deleted), stamp: row.stamp };
  });

  }
  const db = getSqliteDb();

  const normalizedStatus = String(status || '').trim().toLowerCase();
  const activeOnly = isUser || !['inactive', 'all'].includes(normalizedStatus);
  let query = `SELECT custNo, custName, address, payTerms, status, stamp FROM ${activeOnly ? 'v_active_customer' : 'CUSTOMER'}`;
  const conditions: string[] = [];
  const params: any[] = [];

  if (!isUser && normalizedStatus === 'inactive') {
    conditions.push("status = 'Inactive'");
  }

  if (search && search.trim()) {
    conditions.push('(LOWER(custNo) LIKE ? OR LOWER(custName) LIKE ? OR LOWER(address) LIKE ?)');
    const term = `%${search.trim().toLowerCase()}%`;
    params.push(term, term, term);
  }

  if (conditions.length > 0) {
    query += ' WHERE ' + conditions.join(' AND ');
  }

  query += ' ORDER BY custNo ASC';

  const rows = db.prepare(query).all(...params) as any[];

  return rows.map((r) => {
    if (isUser) {
      return {
        custNo: r.custNo,
        custName: r.custName,
        address: r.address,
        payTerms: r.payTerms,
      };
    }
    return {
      custNo: r.custNo,
      custName: r.custName,
      address: r.address,
      payTerms: r.payTerms,
      status: r.status,
      stamp: r.stamp,
    };
  });
}

// ------------------------------------------------------------------------------
// S2-DBA-02: Product pricing as of an explicit caller-supplied date.
// This is server-side data access only; routes must enforce their own RBAC.
// ------------------------------------------------------------------------------
export interface ProductPriceAsOf {
  prodCode: string;
  description: string;
  unit: string | null;
  status: string;
  stamp: string;
  currentPrice: number | null;
}

export async function getProductPricesAsOf(targetDate: string): Promise<ProductPriceAsOf[]> {
  const { assertTargetDate, listProductPricesAsOfSqlite } = require('../db/productPrices.cjs');
  const asOf = assertTargetDate(targetDate);
  if (!isSupabaseConfigured()) {
    return listProductPricesAsOfSqlite(getSqliteDb(), asOf) as ProductPriceAsOf[];
  }
  const supabase = requireSupabaseClient();
  const [{ data: products, error: productError }, { data: prices, error: priceError }] =
    await Promise.all([
      supabase.from('product').select('prodcode, description, unit, is_deleted, stamp'),
      supabase
        .from('pricehist')
        .select('prodcode, unitprice, effdate')
        .eq('is_deleted', false)
        .lte('effdate', asOf)
        .order('effdate', { ascending: false }),
    ]);
  if (productError) throw new Error(`Product price lookup failed: ${productError.message}`);
  if (priceError) throw new Error(`Product price lookup failed: ${priceError.message}`);

  const pricesByProduct = new Map<string, number>();
  for (const price of prices || []) {
    if (!pricesByProduct.has(price.prodcode)) pricesByProduct.set(price.prodcode, Number(price.unitprice));
  }
  return (products || [])
    .filter((product: any) => !product.is_deleted)
    .map((product: any) => ({
      prodCode: product.prodcode,
      description: product.description,
      unit: product.unit ?? null,
      status: mapStatus(product.is_deleted),
      stamp: product.stamp,
      currentPrice: pricesByProduct.get(product.prodcode) ?? null,
    }));
}

export interface ProductRecord {
  prodCode: string;
  description: string;
  unit?: string | null;
  currentPrice: number | null;
  status?: string;
  stamp?: string;
}

export async function getProducts({
  search,
  status,
  role = 'User',
}: {
  search?: string;
  status?: string;
  role?: string;
} = {}): Promise<ProductRecord[]> {
  const isUser = role !== 'Admin' && role !== 'Superadmin';
  if (isSupabaseConfigured()) {
  const supabase = requireSupabaseClient();
  let query = supabase
    .from('product')
    .select('prodcode, description, unit, is_deleted, stamp')
    .order('prodcode', { ascending: true });
  const normalizedStatus = String(status || '').trim().toLowerCase();
  if (isUser || !['inactive', 'all'].includes(normalizedStatus)) {
    query = query.eq('is_deleted', false);
  } else if (normalizedStatus === 'inactive') {
    query = query.eq('is_deleted', true);
  }
  const { data: products, error: productError } = await query;
  if (productError) throw new Error(`Product query failed: ${productError.message}`);
  const [{ data: prices, error: priceError }] = await Promise.all([
    supabase
      .from('pricehist')
      .select('prodcode, unitprice, effdate')
      .eq('is_deleted', false)
      .lte('effdate', new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10))
      .order('effdate', { ascending: false }),
  ]);
  if (priceError) throw new Error(`Product price query failed: ${priceError.message}`);
  const priceByProduct = new Map<string, number>();
  for (const row of prices || []) {
    if (!priceByProduct.has(row.prodcode)) priceByProduct.set(row.prodcode, Number(row.unitprice));
  }
  const rows = (products || []).filter((row: any) => {
    if (!search?.trim()) return true;
    const term = search.trim().toLowerCase();
    return [row.prodcode, row.description]
      .some((value) => String(value || '').toLowerCase().includes(term));
  });
  return rows.map((row: any) => {
    const base = {
      prodCode: row.prodcode,
      description: row.description,
      unit: row.unit ?? null,
      currentPrice: priceByProduct.get(row.prodcode) ?? null,
    };
    return isUser
      ? base
      : { ...base, status: mapStatus(row.is_deleted), stamp: row.stamp };
  });

  }
  const db = getSqliteDb();

  const normalizedStatus = String(status || '').trim().toLowerCase();
  const activeOnly = isUser || !['inactive', 'all'].includes(normalizedStatus);

  let query = `
    SELECT p.prodCode, p.description, p.unit, p.status, p.stamp,
           (SELECT ph.unitPrice
            FROM PRICEHIST ph
            WHERE ph.prodCode = p.prodCode
              AND ph.effDate <= CURRENT_DATE
              AND ph.status = 'Active'
            ORDER BY ph.effDate DESC
            LIMIT 1) AS currentPrice
    FROM ${activeOnly ? 'v_active_product' : 'PRODUCT'} p
  `;

  const conditions: string[] = [];
  const params: any[] = [];

  if (!isUser && normalizedStatus === 'inactive') {
    conditions.push("p.status = 'Inactive'");
  }

  if (search && search.trim()) {
    conditions.push('(LOWER(p.prodCode) LIKE ? OR LOWER(p.description) LIKE ?)');
    const term = `%${search.trim().toLowerCase()}%`;
    params.push(term, term);
  }

  if (conditions.length > 0) {
    query += ' WHERE ' + conditions.join(' AND ');
  }

  query += ' ORDER BY p.prodCode ASC';

  const rows = db.prepare(query).all(...params) as any[];

  return rows.map((r) => {
    const currentPrice = r.currentPrice != null ? Number(r.currentPrice) : null;
    if (isUser) {
      return {
        prodCode: r.prodCode,
        description: r.description,
        unit: r.unit ?? null,
        currentPrice,
      };
    }
    return {
      prodCode: r.prodCode,
      description: r.description,
      unit: r.unit ?? null,
      currentPrice,
      status: r.status,
      stamp: r.stamp,
    };
  });
}

export const ALLOWED_PRODUCT_UNITS = [
  'pcs',
  'can',
  'pair',
  'meter',
  'box',
  'kg',
  'set',
  'License',
  'Service',
  'User/Mo',
];

export async function createProduct({
  prodCode,
  description,
  unit,
  actor = 'system',
}: {
  prodCode: string;
  description: string;
  unit: string;
  actor?: string;
}): Promise<ProductRecord> {
  if (!isSupabaseConfigured()) {
    const db = getSqliteDb();
    const existing = db.prepare('SELECT 1 FROM PRODUCT WHERE prodCode = ?').get(prodCode);
    if (existing) throw Object.assign(new Error(`Product with code '${prodCode}' already exists`), { status: 409 });
    const stamp = formatJobStamp('CREATED', actor);
    db.prepare(`INSERT INTO PRODUCT (prodCode, description, unit, status, stamp) VALUES (?, ?, ?, 'Active', ?)`)
      .run(prodCode, description, unit, stamp);
    return { prodCode, description, unit, currentPrice: null, status: 'Active', stamp };
  }
  const stamp = formatJobStamp('CREATED', actor);
  const { data, error } = await requireSupabaseClient()
    .from('product')
    .insert({ prodcode: prodCode, description, unit, is_deleted: false, stamp })
    .select('prodcode, description, unit, is_deleted, stamp')
    .single();
  if (error) throwSupabaseWriteError(error);
  return {
    prodCode: data.prodcode,
    description: data.description,
    unit: data.unit,
    currentPrice: null,
    status: mapStatus(data.is_deleted),
    stamp: data.stamp,
  };
}

export async function updateProduct({
  prodCode,
  newProdCode,
  description,
  unit,
  actor = 'system',
}: {
  prodCode: string;
  newProdCode?: string;
  description?: string;
  unit?: string;
  actor?: string;
}): Promise<ProductRecord> {
  if (!isSupabaseConfigured()) {
    const db = getSqliteDb();
    const existing = db.prepare('SELECT * FROM PRODUCT WHERE prodCode = ?').get(prodCode) as any;
    if (!existing) throw Object.assign(new Error('Product not found'), { status: 404 });
    const updatedCode = newProdCode?.trim() || prodCode;
    const newDescription = description !== undefined ? description : existing.description;
    const newUnit = unit !== undefined ? unit : existing.unit;
    const stamp = formatJobStamp('EDITED', actor);
    try {
      db.prepare('UPDATE PRODUCT SET prodCode = ?, description = ?, unit = ?, stamp = ? WHERE prodCode = ?')
        .run(updatedCode, newDescription, newUnit, stamp, prodCode);
    } catch (error: any) {
      if (String(error.message).includes('UNIQUE constraint failed')) {
        throw Object.assign(new Error(`Product with code '${updatedCode}' already exists`), { status: 409 });
      }
      throw error;
    }
    return { prodCode: updatedCode, description: newDescription, unit: newUnit, currentPrice: null, status: existing.status, stamp };
  }
  const patch: Record<string, unknown> = { stamp: formatJobStamp('EDITED', actor) };
  if (newProdCode !== undefined) patch.prodcode = newProdCode.trim();
  if (description !== undefined) patch.description = description;
  if (unit !== undefined) patch.unit = unit;
  const { data, error } = await requireSupabaseClient()
    .from('product')
    .update(patch)
    .eq('prodcode', prodCode)
    .select('prodcode, description, unit, is_deleted, stamp')
    .maybeSingle();
  if (error) throwSupabaseWriteError(error);
  if (!data) throw Object.assign(new Error('Product not found'), { status: 404 });
  return {
    prodCode: data.prodcode,
    description: data.description,
    unit: data.unit,
    currentPrice: null,
    status: mapStatus(data.is_deleted),
    stamp: data.stamp,
  };
}

export async function softDeleteProduct({
  prodCode,
  actor = 'system',
}: {
  prodCode: string;
  actor?: string;
}): Promise<ProductRecord> {
  if (!isSupabaseConfigured()) {
    const db = getSqliteDb();
    const existing = db.prepare('SELECT * FROM PRODUCT WHERE prodCode = ?').get(prodCode) as any;
    if (!existing) throw Object.assign(new Error('Product not found'), { status: 404 });
    if (existing.status === 'Inactive') throw Object.assign(new Error('Product is already inactive / deleted'), { status: 400 });
    const stamp = formatJobStamp('DELETED', actor);
    db.prepare("UPDATE PRODUCT SET status = 'Inactive', stamp = ? WHERE prodCode = ?").run(stamp, prodCode);
    return { ...existing, status: 'Inactive', stamp, currentPrice: null };
  }
  const stamp = formatJobStamp('DELETED', actor);
  const { data, error } = await requireSupabaseClient()
    .from('product')
    .update({ is_deleted: true, stamp })
    .eq('prodcode', prodCode)
    .eq('is_deleted', false)
    .select('prodcode, description, unit, is_deleted, stamp')
    .maybeSingle();
  if (error) throwSupabaseWriteError(error);
  if (!data) {
    const { data: existing, error: lookupError } = await requireSupabaseClient()
      .from('product')
      .select('prodcode')
      .eq('prodcode', prodCode)
      .maybeSingle();
    if (lookupError) throw new Error(lookupError.message);
    if (!existing) throw Object.assign(new Error('Product not found'), { status: 404 });
    throw Object.assign(new Error('Product is already inactive / deleted'), { status: 400 });
  }
  return {
    prodCode: data.prodcode,
    description: data.description,
    unit: data.unit,
    currentPrice: null,
    status: 'Inactive',
    stamp: data.stamp,
  };
}

export async function restoreProduct({
  prodCode,
  actor = 'system',
}: {
  prodCode: string;
  actor?: string;
}): Promise<ProductRecord> {
  if (!isSupabaseConfigured()) {
    const db = getSqliteDb();
    const existing = db.prepare('SELECT * FROM PRODUCT WHERE prodCode = ?').get(prodCode) as any;
    if (!existing) throw Object.assign(new Error('Product not found'), { status: 404 });
    if (existing.status === 'Active') throw Object.assign(new Error('Product is already active'), { status: 400 });
    const stamp = formatJobStamp('RESTORED', actor);
    db.prepare("UPDATE PRODUCT SET status = 'Active', stamp = ? WHERE prodCode = ?").run(stamp, prodCode);
    return { ...existing, status: 'Active', stamp, currentPrice: null };
  }
  const stamp = formatJobStamp('RESTORED', actor);
  const { data, error } = await requireSupabaseClient()
    .from('product')
    .update({ is_deleted: false, stamp })
    .eq('prodcode', prodCode)
    .eq('is_deleted', true)
    .select('prodcode, description, unit, stamp')
    .maybeSingle();
  if (error) throwSupabaseWriteError(error);
  if (!data) {
    const { data: existing, error: lookupError } = await requireSupabaseClient()
      .from('product')
      .select('prodcode')
      .eq('prodcode', prodCode)
      .maybeSingle();
    if (lookupError) throw new Error(lookupError.message);
    if (!existing) throw Object.assign(new Error('Product not found'), { status: 404 });
    throw Object.assign(new Error('Product is already active'), { status: 400 });
  }
  return {
    prodCode: data.prodcode,
    description: data.description,
    unit: data.unit,
    currentPrice: null,
    status: 'Active',
    stamp: data.stamp,
  };
}

export async function createCustomer({
  custNo,
  custName,
  address,
  payTerms,
  actor = 'system',
}: {
  custNo: string;
  custName: string;
  address?: string | null;
  payTerms: string;
  actor?: string;
}): Promise<CustomerRecord> {
  if (isSupabaseConfigured()) {
    const stamp = formatJobStamp('CREATED', actor);
    const { data, error } = await requireSupabaseClient()
      .from('customer')
      .insert({
        custno: custNo,
        custname: custName,
        address: address || null,
        payterm: payTerms,
        is_deleted: false,
        stamp,
      })
      .select('custno, custname, address, payterm, is_deleted, stamp')
      .single();
    if (error) throwSupabaseWriteError(error);
    return {
      custNo: data.custno,
      custName: data.custname,
      address: data.address,
      payTerms: data.payterm,
      status: mapStatus(data.is_deleted),
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const existing = db.prepare('SELECT 1 FROM CUSTOMER WHERE custNo = ?').get(custNo);
  if (existing) {
    const err = new Error(`Customer with number '${custNo}' already exists`);
    (err as any).status = 409;
    throw err;
  }

  const pad = (n: number) => String(n).padStart(2, '0');
  const now = new Date();
  let hours = now.getHours();
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  const stamp = `CREATED ${actor} ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(hours)}:${pad(now.getMinutes())} ${ampm}`;

  db.prepare(`
    INSERT INTO CUSTOMER (custNo, custName, address, payTerms, status, stamp)
    VALUES (?, ?, ?, ?, 'Active', ?)
  `).run(custNo, custName, address || null, payTerms, stamp);

  return {
    custNo,
    custName,
    address: address || null,
    payTerms,
    status: 'Active',
    stamp,
  };
}

export async function updateCustomer({
  custNo,
  custName,
  address,
  payTerms,
  actor = 'system',
}: {
  custNo: string;
  custName?: string;
  address?: string | null;
  payTerms?: string;
  actor?: string;
}): Promise<CustomerRecord> {
  if (isSupabaseConfigured()) {
    const patch: Record<string, unknown> = { stamp: formatJobStamp('EDITED', actor) };
    if (custName !== undefined) patch.custname = custName;
    if (address !== undefined) patch.address = address || null;
    if (payTerms !== undefined) patch.payterm = payTerms;
    const { data, error } = await requireSupabaseClient()
      .from('customer')
      .update(patch)
      .eq('custno', custNo)
      .select('custno, custname, address, payterm, is_deleted, stamp')
      .maybeSingle();
    if (error) throwSupabaseWriteError(error);
    if (!data) throw Object.assign(new Error('Customer not found'), { status: 404 });
    return {
      custNo: data.custno,
      custName: data.custname,
      address: data.address,
      payTerms: data.payterm,
      status: mapStatus(data.is_deleted),
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const existing = db.prepare('SELECT * FROM CUSTOMER WHERE custNo = ?').get(custNo) as any;
  if (!existing) {
    const err = new Error('Customer not found');
    (err as any).status = 404;
    throw err;
  }

  const newName = custName !== undefined ? custName : existing.custName;
  const newAddress = address !== undefined ? address : existing.address;
  const newPayTerms = payTerms !== undefined ? payTerms : existing.payTerms;

  const pad = (n: number) => String(n).padStart(2, '0');
  const now = new Date();
  let hours = now.getHours();
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  const stamp = `EDITED ${actor} ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(hours)}:${pad(now.getMinutes())} ${ampm}`;

  db.prepare(`
    UPDATE CUSTOMER
    SET custName = ?, address = ?, payTerms = ?, stamp = ?
    WHERE custNo = ?
  `).run(newName, newAddress || null, newPayTerms, stamp, custNo);

  return {
    custNo,
    custName: newName,
    address: newAddress || null,
    payTerms: newPayTerms,
    status: existing.status,
    stamp,
  };
}

export async function softDeleteCustomer({
  custNo,
  actor = 'system',
}: {
  custNo: string;
  actor?: string;
}): Promise<CustomerRecord> {
  if (isSupabaseConfigured()) {
    const stamp = formatJobStamp('DELETED', actor);
    const { data, error } = await requireSupabaseClient()
      .from('customer')
      .update({ is_deleted: true, stamp })
      .eq('custno', custNo)
      .eq('is_deleted', false)
      .select('custno, custname, address, payterm, stamp')
      .maybeSingle();
    if (error) throwSupabaseWriteError(error);
    if (!data) {
      const { data: existing, error: lookupError } = await requireSupabaseClient()
        .from('customer')
        .select('custno')
        .eq('custno', custNo)
        .maybeSingle();
      if (lookupError) throw new Error(lookupError.message);
      if (!existing) throw Object.assign(new Error('Customer not found'), { status: 404 });
      throw Object.assign(new Error('Customer is already inactive / deleted'), { status: 400 });
    }
    return {
      custNo: data.custno,
      custName: data.custname,
      address: data.address,
      payTerms: data.payterm,
      status: 'Inactive',
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const existing = db.prepare('SELECT * FROM CUSTOMER WHERE custNo = ?').get(custNo) as any;
  if (!existing) {
    const err = new Error('Customer not found');
    (err as any).status = 404;
    throw err;
  }

  if (existing.status === 'Inactive') {
    const err = new Error('Customer is already inactive / deleted');
    (err as any).status = 400;
    throw err;
  }

  const pad = (n: number) => String(n).padStart(2, '0');
  const now = new Date();
  let hours = now.getHours();
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  const stamp = `DELETED ${actor} ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(hours)}:${pad(now.getMinutes())} ${ampm}`;

  try {
    db.prepare(`
      UPDATE CUSTOMER
      SET status = 'Inactive', stamp = ?
      WHERE custNo = ?
    `).run(stamp, custNo);
  } catch (error) {
    throwSqliteTriggerConflict(error);
  }

  return {
    custNo,
    custName: existing.custName,
    address: existing.address,
    payTerms: existing.payTerms,
    status: 'Inactive',
    stamp,
  };
}

export async function restoreCustomer({
  custNo,
  actor = 'system',
}: {
  custNo: string;
  actor?: string;
}): Promise<CustomerRecord> {
  if (isSupabaseConfigured()) {
    const stamp = formatJobStamp('RESTORED', actor);
    const { data, error } = await requireSupabaseClient()
      .from('customer')
      .update({ is_deleted: false, stamp })
      .eq('custno', custNo)
      .eq('is_deleted', true)
      .select('custno, custname, address, payterm, stamp')
      .maybeSingle();
    if (error) throwSupabaseWriteError(error);
    if (!data) {
      const { data: existing, error: lookupError } = await requireSupabaseClient()
        .from('customer')
        .select('custno')
        .eq('custno', custNo)
        .maybeSingle();
      if (lookupError) throw new Error(lookupError.message);
      if (!existing) throw Object.assign(new Error('Customer not found'), { status: 404 });
      throw Object.assign(new Error('Customer is already active'), { status: 400 });
    }
    return {
      custNo: data.custno,
      custName: data.custname,
      address: data.address,
      payTerms: data.payterm,
      status: 'Active',
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const existing = db.prepare('SELECT * FROM CUSTOMER WHERE custNo = ?').get(custNo) as any;
  if (!existing) {
    const err = new Error('Customer not found');
    (err as any).status = 404;
    throw err;
  }

  if (existing.status === 'Active') {
    const err = new Error('Customer is already active');
    (err as any).status = 400;
    throw err;
  }

  const pad = (n: number) => String(n).padStart(2, '0');
  const now = new Date();
  let hours = now.getHours();
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  const stamp = `RESTORED ${actor} ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(hours)}:${pad(now.getMinutes())} ${ampm}`;

  db.prepare(`
    UPDATE CUSTOMER
    SET status = 'Active', stamp = ?
    WHERE custNo = ?
  `).run(stamp, custNo);

  return {
    custNo,
    custName: existing.custName,
    address: existing.address,
    payTerms: existing.payTerms,
    status: 'Active',
    stamp,
  };
}

export interface JobRecord {
  jobCode: string;
  jobDesc: string | null;
  status?: 'Active' | 'Inactive';
  stamp?: string;
}

export interface JobListResult {
  jobs: JobRecord[];
  total: number;
  counts?: {
    active: number;
    inactive: number;
    all: number;
  };
}

export async function getJobs({
  search,
  status,
  role = 'User',
}: {
  search?: string;
  status?: string;
  role?: string;
} = {}): Promise<JobListResult> {
  const isUser = role !== 'Admin' && role !== 'Superadmin';
  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const normalizedStatus = String(status || '').trim().toLowerCase();
    let query = supabase.from('job').select('jobcode, jobdesc, is_deleted, stamp').order('jobcode');
    if (isUser || !['inactive', 'all'].includes(normalizedStatus)) query = query.eq('is_deleted', false);
    else if (normalizedStatus === 'inactive') query = query.eq('is_deleted', true);
    const { data, error } = await query;
    if (error) throw new Error(`Job query failed: ${error.message}`);
    const rows = (data || []).filter((row: any) => {
      if (!search?.trim()) return true;
      const term = search.trim().toLowerCase();
      return [row.jobcode, row.jobdesc].some((value) => String(value || '').toLowerCase().includes(term));
    });
    const jobs = rows.map((row: any) => ({
      jobCode: row.jobcode,
      jobDesc: row.jobdesc,
      ...(isUser ? {} : { status: mapStatus(row.is_deleted), stamp: row.stamp }),
    }));
    if (isUser) return { jobs, total: jobs.length };
    const { data: allRows, error: countError } = await supabase.from('job').select('is_deleted');
    if (countError) throw new Error(`Job counts query failed: ${countError.message}`);
    const active = (allRows || []).filter((row: any) => !row.is_deleted).length;
    const inactive = (allRows || []).length - active;
    return { jobs, total: jobs.length, counts: { active, inactive, all: active + inactive } };
  }
  const db = getSqliteDb();

  const normalizedStatus = String(status || '').trim().toLowerCase();
  const activeOnly = isUser || !['inactive', 'all'].includes(normalizedStatus);

  let query = 'SELECT jobCode, jobDesc, status, stamp FROM JOB';
  const conditions: string[] = [];
  const params: any[] = [];

  if (activeOnly) {
    conditions.push("status = 'Active'");
  } else if (!isUser && normalizedStatus === 'inactive') {
    conditions.push("status = 'Inactive'");
  }

  if (search && search.trim()) {
    conditions.push('(LOWER(jobCode) LIKE ? OR LOWER(jobDesc) LIKE ?)');
    const term = `%${search.trim().toLowerCase()}%`;
    params.push(term, term);
  }

  if (conditions.length > 0) {
    query += ' WHERE ' + conditions.join(' AND ');
  }

  query += ' ORDER BY jobCode ASC';

  const rows = db.prepare(query).all(...params) as Array<{
    jobCode: string;
    jobDesc: string | null;
    status: 'Active' | 'Inactive';
    stamp: string;
  }>;

  if (isUser) {
    const jobs = rows.map((r) => ({
      jobCode: r.jobCode,
      jobDesc: r.jobDesc,
    }));
    return { jobs, total: jobs.length };
  }

  const countRows = db
    .prepare('SELECT status, COUNT(*) AS count FROM JOB GROUP BY status')
    .all() as Array<{ status: string; count: number }>;

  let active = 0;
  let inactive = 0;
  for (const row of countRows) {
    if (row.status === 'Active') active = Number(row.count || 0);
    else if (row.status === 'Inactive') inactive = Number(row.count || 0);
  }

  const jobs = rows.map((r) => ({
    jobCode: r.jobCode,
    jobDesc: r.jobDesc,
    status: r.status,
    stamp: r.stamp,
  }));

  return {
    jobs,
    total: jobs.length,
    counts: {
      active,
      inactive,
      all: active + inactive,
    },
  };
}

function formatJobStamp(action: string, actor: string): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const now = new Date();
  let hours = now.getHours();
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return `${action} ${actor} ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(hours)}:${pad(now.getMinutes())} ${ampm}`;
}

export async function createJob({
  jobCode,
  jobDesc,
  actor = 'system',
}: {
  jobCode: string;
  jobDesc: string;
  actor?: string;
}): Promise<JobRecord> {
  if (isSupabaseConfigured()) {
    const trimmedCode = jobCode.trim();
    const trimmedDesc = jobDesc.trim();
    const stamp = formatJobStamp('CREATED', actor);
    const { data, error } = await requireSupabaseClient()
      .from('job')
      .insert({ jobcode: trimmedCode, jobdesc: trimmedDesc, is_deleted: false, stamp })
      .select('jobcode, jobdesc, is_deleted, stamp')
      .single();
    if (error) throwSupabaseWriteError(error);
    return { jobCode: data.jobcode, jobDesc: data.jobdesc, status: mapStatus(data.is_deleted), stamp: data.stamp };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedCode = jobCode.trim();
  const trimmedDesc = jobDesc.trim();

  const existing = db.prepare('SELECT 1 FROM JOB WHERE jobCode = ?').get(trimmedCode);
  if (existing) {
    const err = new Error(`Job with code '${trimmedCode}' already exists`);
    (err as any).status = 409;
    throw err;
  }

  const stamp = formatJobStamp('CREATED', actor);

  db.prepare(`
    INSERT INTO JOB (jobCode, jobDesc, status, stamp)
    VALUES (?, ?, 'Active', ?)
  `).run(trimmedCode, trimmedDesc, stamp);

  return {
    jobCode: trimmedCode,
    jobDesc: trimmedDesc,
    status: 'Active',
    stamp,
  };
}

export async function updateJob({
  jobCode,
  jobDesc,
  actor = 'system',
}: {
  jobCode: string;
  jobDesc: string;
  actor?: string;
}): Promise<JobRecord> {
  if (isSupabaseConfigured()) {
    const trimmedCode = jobCode.trim();
    const stamp = formatJobStamp('EDITED', actor);
    const { data, error } = await requireSupabaseClient()
      .from('job')
      .update({ jobdesc: jobDesc.trim(), stamp })
      .eq('jobcode', trimmedCode)
      .select('jobcode, jobdesc, is_deleted, stamp')
      .maybeSingle();
    if (error) throwSupabaseWriteError(error);
    if (!data) throw Object.assign(new Error('Job not found'), { status: 404 });
    return { jobCode: data.jobcode, jobDesc: data.jobdesc, status: mapStatus(data.is_deleted), stamp: data.stamp };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedCode = jobCode.trim();
  const trimmedDesc = jobDesc.trim();

  const existing = db.prepare('SELECT * FROM JOB WHERE jobCode = ?').get(trimmedCode) as any;
  if (!existing) {
    const err = new Error('Job not found');
    (err as any).status = 404;
    throw err;
  }

  const stamp = formatJobStamp('EDITED', actor);

  db.prepare(`
    UPDATE JOB
    SET jobDesc = ?, stamp = ?
    WHERE jobCode = ?
  `).run(trimmedDesc, stamp, trimmedCode);

  return {
    jobCode: trimmedCode,
    jobDesc: trimmedDesc,
    status: existing.status,
    stamp,
  };
}

export async function softDeleteJob({
  jobCode,
  actor = 'system',
}: {
  jobCode: string;
  actor?: string;
}): Promise<JobRecord> {
  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const { data: history, error: historyError } = await supabase
      .from('jobhistory')
      .select('empno')
      .eq('jobcode', jobCode.trim())
      .eq('is_deleted', false)
      .limit(1);
    if (historyError) throw new Error(`Job history lookup failed: ${historyError.message}`);
    if (history?.length) {
      throw Object.assign(new Error('Cannot delete job: active job history records reference this job'), {
        status: 409,
      });
    }
    const data = await setSupabaseDeletedState('job', { jobcode: jobCode.trim() }, true, actor);
    return { jobCode: data.jobcode, jobDesc: data.jobdesc, status: 'Inactive', stamp: data.stamp };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedCode = jobCode.trim();
  const existing = db.prepare('SELECT * FROM JOB WHERE jobCode = ?').get(trimmedCode) as any;
  if (!existing) {
    const err = new Error('Job not found');
    (err as any).status = 404;
    throw err;
  }

  if (existing.status === 'Inactive') {
    const err = new Error('Job is already inactive');
    (err as any).status = 400;
    throw err;
  }

  const hasActiveHistory = db
    .prepare("SELECT 1 FROM JOBHISTORY WHERE jobCode = ? AND status = 'Active' LIMIT 1")
    .get(trimmedCode);
  if (hasActiveHistory) {
    const err = new Error('Cannot delete job: active job history records reference this job');
    (err as any).status = 409;
    throw err;
  }

  const stamp = formatJobStamp('DELETED', actor);

  db.prepare("UPDATE JOB SET status = 'Inactive', stamp = ? WHERE jobCode = ?").run(stamp, trimmedCode);

  return {
    jobCode: trimmedCode,
    jobDesc: existing.jobDesc,
    status: 'Inactive',
    stamp,
  };
}

export async function restoreJob({
  jobCode,
  actor = 'system',
}: {
  jobCode: string;
  actor?: string;
}): Promise<JobRecord> {
  if (isSupabaseConfigured()) {
    const data = await setSupabaseDeletedState('job', { jobcode: jobCode.trim() }, false, actor);
    return { jobCode: data.jobcode, jobDesc: data.jobdesc, status: 'Active', stamp: data.stamp };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedCode = jobCode.trim();
  const existing = db.prepare('SELECT * FROM JOB WHERE jobCode = ?').get(trimmedCode) as any;
  if (!existing) {
    const err = new Error('Job not found');
    (err as any).status = 404;
    throw err;
  }

  if (existing.status === 'Active') {
    const err = new Error('Job is already active');
    (err as any).status = 400;
    throw err;
  }

  const stamp = formatJobStamp('EDITED', actor);

  db.prepare("UPDATE JOB SET status = 'Active', stamp = ? WHERE jobCode = ?").run(stamp, trimmedCode);

  return {
    jobCode: trimmedCode,
    jobDesc: existing.jobDesc,
    status: 'Active',
    stamp,
  };
}

export interface DepartmentRecord {
  deptCode: string;
  deptName: string | null;
  status?: string;
  stamp?: string;
}

export interface DepartmentListResult {
  departments: DepartmentRecord[];
  total: number;
  counts?: {
    active: number;
    inactive: number;
    all: number;
  };
}

export async function getDepartments({
  search,
  status,
  role = 'Admin',
}: {
  search?: string;
  status?: string;
  role?: string;
} = {}): Promise<DepartmentListResult> {
  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const isStandardUser = role === 'User';
    const normalizedStatus = String(status || '').trim().toLowerCase();
    let query = supabase
      .from('department')
      .select('deptcode, deptname, is_deleted, stamp')
      .order('deptcode');
    if (isStandardUser || !['inactive', 'all'].includes(normalizedStatus)) {
      query = query.eq('is_deleted', false);
    } else if (normalizedStatus === 'inactive') {
      query = query.eq('is_deleted', true);
    }
    const { data, error } = await query;
    if (error) throw new Error(`Department query failed: ${error.message}`);
    const rows = (data || []).filter((row: any) => {
      if (!search?.trim()) return true;
      const term = search.trim().toLowerCase();
      return [row.deptcode, row.deptname].some((value) => String(value || '').toLowerCase().includes(term));
    });
    const departments = rows.map((row: any) => ({
      deptCode: row.deptcode,
      deptName: row.deptname,
      ...(isStandardUser ? {} : { status: mapStatus(row.is_deleted), stamp: row.stamp }),
    }));
    if (isStandardUser) return { departments, total: departments.length };
    const { data: allRows, error: countError } = await supabase.from('department').select('is_deleted');
    if (countError) throw new Error(`Department counts query failed: ${countError.message}`);
    const active = (allRows || []).filter((row: any) => !row.is_deleted).length;
    const inactive = (allRows || []).length - active;
    return { departments, total: departments.length, counts: { active, inactive, all: active + inactive } };
  }
  const db = getSqliteDb();
  const isStandardUser = role === 'User';

  let query = 'SELECT deptCode, deptName, status, stamp FROM DEPARTMENT';
  const whereClauses: string[] = [];
  const params: any[] = [];

  if (isStandardUser) {
    whereClauses.push("status = 'Active'");
  } else {
    const normalizedStatus = String(status || '').trim().toLowerCase();
    if (normalizedStatus === 'inactive') {
      whereClauses.push("status = 'Inactive'");
    } else if (normalizedStatus === 'all') {
      // No status filter
    } else {
      whereClauses.push("status = 'Active'");
    }
  }

  if (search && search.trim().length > 0) {
    const pattern = `%${search.trim().toLowerCase()}%`;
    whereClauses.push('(LOWER(deptCode) LIKE ? OR LOWER(deptName) LIKE ?)');
    params.push(pattern, pattern);
  }

  if (whereClauses.length > 0) {
    query += ' WHERE ' + whereClauses.join(' AND ');
  }

  query += ' ORDER BY deptCode ASC';

  const rows = db.prepare(query).all(...params) as any[];
  const departments: DepartmentRecord[] = rows.map((r) => {
    if (isStandardUser) {
      return {
        deptCode: r.deptCode,
        deptName: r.deptName ?? null,
      };
    }
    return {
      deptCode: r.deptCode,
      deptName: r.deptName ?? null,
      status: r.status,
      stamp: r.stamp,
    };
  });

  if (isStandardUser) {
    return {
      departments,
      total: departments.length,
    };
  }

  const countRows = db.prepare('SELECT status, COUNT(*) as count FROM DEPARTMENT GROUP BY status').all() as any[];
  let active = 0;
  let inactive = 0;
  for (const row of countRows) {
    if (row.status === 'Active') active = Number(row.count || 0);
    else if (row.status === 'Inactive') inactive = Number(row.count || 0);
  }

  return {
    departments,
    total: departments.length,
    counts: {
      active,
      inactive,
      all: active + inactive,
    },
  };
}

export async function createDepartment({
  deptCode,
  deptName,
  actor = 'system',
}: {
  deptCode: string;
  deptName: string;
  actor?: string;
}): Promise<DepartmentRecord> {
  if (isSupabaseConfigured()) {
    const trimmedCode = deptCode.trim();
    const trimmedName = deptName.trim();
    const stamp = formatJobStamp('CREATED', actor);
    const { data, error } = await requireSupabaseClient()
      .from('department')
      .insert({ deptcode: trimmedCode, deptname: trimmedName, is_deleted: false, stamp })
      .select('deptcode, deptname, is_deleted, stamp')
      .single();
    if (error) throwSupabaseWriteError(error);
    return { deptCode: data.deptcode, deptName: data.deptname, status: 'Active', stamp: data.stamp };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedCode = deptCode.trim();
  const trimmedName = deptName.trim();

  const existing = db.prepare('SELECT 1 FROM DEPARTMENT WHERE deptCode = ?').get(trimmedCode);
  if (existing) {
    const err = new Error(`Department with code '${trimmedCode}' already exists`);
    (err as any).status = 409;
    throw err;
  }

  const stamp = formatJobStamp('CREATED', actor);

  db.prepare(
    `INSERT INTO DEPARTMENT (deptCode, deptName, status, stamp)
     VALUES (?, ?, 'Active', ?)`
  ).run(trimmedCode, trimmedName, stamp);

  return {
    deptCode: trimmedCode,
    deptName: trimmedName,
    status: 'Active',
    stamp,
  };
}

export async function updateDepartment({
  deptCode,
  deptName,
  actor = 'system',
}: {
  deptCode: string;
  deptName: string;
  actor?: string;
}): Promise<DepartmentRecord> {
  if (isSupabaseConfigured()) {
    const trimmedCode = deptCode.trim();
    const stamp = formatJobStamp('EDITED', actor);
    const { data, error } = await requireSupabaseClient()
      .from('department')
      .update({ deptname: deptName.trim(), stamp })
      .eq('deptcode', trimmedCode)
      .select('deptcode, deptname, is_deleted, stamp')
      .maybeSingle();
    if (error) throwSupabaseWriteError(error);
    if (!data) throw Object.assign(new Error('Department not found'), { status: 404 });
    return {
      deptCode: data.deptcode,
      deptName: data.deptname,
      status: mapStatus(data.is_deleted),
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedCode = deptCode.trim();
  const trimmedName = deptName.trim();

  const existing = db.prepare('SELECT * FROM DEPARTMENT WHERE deptCode = ?').get(trimmedCode) as any;
  if (!existing) {
    const err = new Error('Department not found');
    (err as any).status = 404;
    throw err;
  }

  const stamp = formatJobStamp('EDITED', actor);

  db.prepare('UPDATE DEPARTMENT SET deptName = ?, stamp = ? WHERE deptCode = ?').run(
    trimmedName,
    stamp,
    trimmedCode
  );

  return {
    deptCode: trimmedCode,
    deptName: trimmedName,
    status: existing.status,
    stamp,
  };
}

export async function softDeleteDepartment({
  deptCode,
  actor = 'system',
}: {
  deptCode: string;
  actor?: string;
}): Promise<DepartmentRecord> {
  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const { data: history, error: historyError } = await supabase
      .from('jobhistory')
      .select('empno')
      .eq('deptcode', deptCode.trim())
      .eq('is_deleted', false)
      .limit(1);
    if (historyError) throw new Error(`Department history lookup failed: ${historyError.message}`);
    if (history?.length) {
      throw Object.assign(
        new Error('Cannot delete department: active job history records reference this department'),
        { status: 409 }
      );
    }
    const data = await setSupabaseDeletedState(
      'department',
      { deptcode: deptCode.trim() },
      true,
      actor
    );
    return { deptCode: data.deptcode, deptName: data.deptname, status: 'Inactive', stamp: data.stamp };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedCode = deptCode.trim();
  const existing = db.prepare('SELECT * FROM DEPARTMENT WHERE deptCode = ?').get(trimmedCode) as any;
  if (!existing) {
    const err = new Error('Department not found');
    (err as any).status = 404;
    throw err;
  }

  if (existing.status === 'Inactive') {
    const err = new Error('Department is already inactive');
    (err as any).status = 400;
    throw err;
  }

  const child = db
    .prepare("SELECT 1 FROM JOBHISTORY WHERE deptCode = ? AND status = 'Active' LIMIT 1")
    .get(trimmedCode);
  if (child) {
    const err = new Error('Cannot delete department: active job history records reference this department');
    (err as any).status = 409;
    throw err;
  }

  const stamp = formatJobStamp('DELETED', actor);

  db.prepare("UPDATE DEPARTMENT SET status = 'Inactive', stamp = ? WHERE deptCode = ?").run(
    stamp,
    trimmedCode
  );

  return {
    deptCode: trimmedCode,
    deptName: existing.deptName,
    status: 'Inactive',
    stamp,
  };
}

export async function restoreDepartment({
  deptCode,
  actor = 'system',
}: {
  deptCode: string;
  actor?: string;
}): Promise<DepartmentRecord> {
  if (isSupabaseConfigured()) {
    const data = await setSupabaseDeletedState(
      'department',
      { deptcode: deptCode.trim() },
      false,
      actor
    );
    return { deptCode: data.deptcode, deptName: data.deptname, status: 'Active', stamp: data.stamp };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedCode = deptCode.trim();
  const existing = db.prepare('SELECT * FROM DEPARTMENT WHERE deptCode = ?').get(trimmedCode) as any;
  if (!existing) {
    const err = new Error('Department not found');
    (err as any).status = 404;
    throw err;
  }

  if (existing.status === 'Active') {
    const err = new Error('Department is already active');
    (err as any).status = 400;
    throw err;
  }

  const stamp = formatJobStamp('EDITED', actor);

  db.prepare("UPDATE DEPARTMENT SET status = 'Active', stamp = ? WHERE deptCode = ?").run(
    stamp,
    trimmedCode
  );

  return {
    deptCode: trimmedCode,
    deptName: existing.deptName,
    status: 'Active',
    stamp,
  };
}

export interface EmployeeRecord {
  empNo: string;
  lastName: string | null;
  firstName: string | null;
  gender: string | null;
  birthDate: string | null;
  hireDate: string | null;
  sepDate: string | null;
  status?: string;
  stamp?: string;
}

export interface EmployeeListResult {
  employees: EmployeeRecord[];
  total: number;
  counts?: {
    active: number;
    inactive: number;
    all: number;
  };
}

export async function getEmployees({
  search,
  status,
  role = 'Admin',
}: {
  search?: string;
  status?: string;
  role?: string;
} = {}): Promise<EmployeeListResult> {
  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const isStandardUser = role === 'User';
    const normalizedStatus = String(status || '').trim().toLowerCase();
    let query = supabase
      .from('employee')
      .select('empno, lastname, firstname, gender, birthdate, hiredate, sepdate, is_deleted, stamp')
      .order('empno');
    if (isStandardUser || !['inactive', 'all'].includes(normalizedStatus)) {
      query = query.eq('is_deleted', false);
    } else if (normalizedStatus === 'inactive') {
      query = query.eq('is_deleted', true);
    }
    const { data, error } = await query;
    if (error) throw new Error(`Employee query failed: ${error.message}`);
    const rows = (data || []).filter((row: any) => {
      if (!search?.trim()) return true;
      const term = search.trim().toLowerCase();
      return [row.empno, row.lastname, row.firstname]
        .some((value) => String(value || '').toLowerCase().includes(term));
    });
    const employees = rows.map((row: any) => {
      const base = {
        empNo: row.empno,
        lastName: row.lastname ?? null,
        firstName: row.firstname ?? null,
        gender: row.gender ?? null,
        birthDate: row.birthdate ?? null,
        hireDate: row.hiredate ?? null,
        sepDate: row.sepdate ?? null,
      };
      return isStandardUser
        ? base
        : { ...base, status: mapStatus(row.is_deleted), stamp: row.stamp };
    });
    if (isStandardUser) return { employees, total: employees.length };
    const { data: allRows, error: countError } = await supabase.from('employee').select('is_deleted');
    if (countError) throw new Error(`Employee counts query failed: ${countError.message}`);
    const active = (allRows || []).filter((row: any) => !row.is_deleted).length;
    const inactive = (allRows || []).length - active;
    return { employees, total: employees.length, counts: { active, inactive, all: active + inactive } };
  }
  const db = getSqliteDb();
  const isStandardUser = role === 'User';

  let query =
    'SELECT empNo, lastName, firstName, gender, birthDate, hireDate, sepDate, status, stamp FROM EMPLOYEE';
  const whereClauses: string[] = [];
  const params: any[] = [];

  if (isStandardUser) {
    whereClauses.push("status = 'Active'");
  } else {
    const normalizedStatus = String(status || '').trim().toLowerCase();
    if (normalizedStatus === 'inactive') {
      whereClauses.push("status = 'Inactive'");
    } else if (normalizedStatus === 'all') {
      // No status filter
    } else {
      whereClauses.push("status = 'Active'");
    }
  }

  if (search && search.trim().length > 0) {
    const pattern = `%${search.trim().toLowerCase()}%`;
    whereClauses.push('(LOWER(empNo) LIKE ? OR LOWER(lastName) LIKE ? OR LOWER(firstName) LIKE ?)');
    params.push(pattern, pattern, pattern);
  }

  if (whereClauses.length > 0) {
    query += ' WHERE ' + whereClauses.join(' AND ');
  }

  query += ' ORDER BY empNo ASC';

  const rows = db.prepare(query).all(...params) as any[];
  const employees: EmployeeRecord[] = rows.map((r) => {
    const base: EmployeeRecord = {
      empNo: r.empNo,
      lastName: r.lastName ?? null,
      firstName: r.firstName ?? null,
      gender: r.gender ?? null,
      birthDate: r.birthDate ?? null,
      hireDate: r.hireDate ?? null,
      sepDate: r.sepDate || null,
    };

    if (isStandardUser) {
      return base;
    }

    return {
      ...base,
      status: r.status,
      stamp: r.stamp,
    };
  });

  if (isStandardUser) {
    return {
      employees,
      total: employees.length,
    };
  }

  const countRows = db.prepare('SELECT status, COUNT(*) as count FROM EMPLOYEE GROUP BY status').all() as any[];
  let active = 0;
  let inactive = 0;
  for (const row of countRows) {
    if (row.status === 'Active') active = Number(row.count || 0);
    else if (row.status === 'Inactive') inactive = Number(row.count || 0);
  }

  return {
    employees,
    total: employees.length,
    counts: {
      active,
      inactive,
      all: active + inactive,
    },
  };
}

export async function createEmployee({
  empNo,
  lastName,
  firstName,
  gender,
  birthDate,
  hireDate,
  sepDate = null,
  actor = 'system',
}: {
  empNo: string;
  lastName: string;
  firstName: string;
  gender: string;
  birthDate: string;
  hireDate: string;
  sepDate?: string | null;
  actor?: string;
}): Promise<EmployeeRecord> {
  if (isSupabaseConfigured()) {
    const trimmedNo = empNo.trim();
    const stamp = formatJobStamp('CREATED', actor);
    const { data, error } = await requireSupabaseClient()
      .from('employee')
      .insert({
        empno: trimmedNo,
        lastname: lastName.trim(),
        firstname: firstName.trim(),
        gender: gender.trim().toUpperCase(),
        birthdate: birthDate.trim(),
        hiredate: hireDate.trim(),
        sepdate: sepDate ? sepDate.trim() : null,
        is_deleted: false,
        stamp,
      })
      .select('empno, lastname, firstname, gender, birthdate, hiredate, sepdate, is_deleted, stamp')
      .single();
    if (error) throwSupabaseWriteError(error);
    return {
      empNo: data.empno,
      lastName: data.lastname,
      firstName: data.firstname,
      gender: data.gender,
      birthDate: data.birthdate,
      hireDate: data.hiredate,
      sepDate: data.sepdate,
      status: mapStatus(data.is_deleted),
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedNo = empNo.trim();
  const existing = db.prepare('SELECT 1 FROM EMPLOYEE WHERE empNo = ?').get(trimmedNo);
  if (existing) {
    const err = new Error(`Employee with number '${trimmedNo}' already exists`);
    (err as any).status = 409;
    throw err;
  }

  const stamp = formatJobStamp('CREATED', actor);

  db.prepare(
    `INSERT INTO EMPLOYEE (empNo, lastName, firstName, gender, birthDate, hireDate, sepDate, status, stamp)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'Active', ?)`
  ).run(
    trimmedNo,
    lastName.trim(),
    firstName.trim(),
    gender.trim().toUpperCase(),
    birthDate.trim(),
    hireDate.trim(),
    sepDate ? sepDate.trim() : null,
    stamp
  );

  return {
    empNo: trimmedNo,
    lastName: lastName.trim(),
    firstName: firstName.trim(),
    gender: gender.trim().toUpperCase(),
    birthDate: birthDate.trim(),
    hireDate: hireDate.trim(),
    sepDate: sepDate ? sepDate.trim() : null,
    status: 'Active',
    stamp,
  };
}

export async function updateEmployee({
  empNo,
  lastName,
  firstName,
  gender,
  birthDate,
  hireDate,
  sepDate = null,
  actor = 'system',
}: {
  empNo: string;
  lastName: string;
  firstName: string;
  gender: string;
  birthDate: string;
  hireDate: string;
  sepDate?: string | null;
  actor?: string;
}): Promise<EmployeeRecord> {
  if (isSupabaseConfigured()) {
    const trimmedNo = empNo.trim();
    const stamp = formatJobStamp('EDITED', actor);
    const { data, error } = await requireSupabaseClient()
      .from('employee')
      .update({
        lastname: lastName.trim(),
        firstname: firstName.trim(),
        gender: gender.trim().toUpperCase(),
        birthdate: birthDate.trim(),
        hiredate: hireDate.trim(),
        sepdate: sepDate ? sepDate.trim() : null,
        stamp,
      })
      .eq('empno', trimmedNo)
      .select('empno, lastname, firstname, gender, birthdate, hiredate, sepdate, is_deleted, stamp')
      .maybeSingle();
    if (error) throwSupabaseWriteError(error);
    if (!data) throw Object.assign(new Error('Employee not found'), { status: 404 });
    return {
      empNo: data.empno,
      lastName: data.lastname,
      firstName: data.firstname,
      gender: data.gender,
      birthDate: data.birthdate,
      hireDate: data.hiredate,
      sepDate: data.sepdate,
      status: mapStatus(data.is_deleted),
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedNo = empNo.trim();
  const existing = db.prepare('SELECT * FROM EMPLOYEE WHERE empNo = ?').get(trimmedNo) as any;
  if (!existing) {
    const err = new Error('Employee not found');
    (err as any).status = 404;
    throw err;
  }

  const stamp = formatJobStamp('EDITED', actor);

  db.prepare(
    `UPDATE EMPLOYEE
     SET lastName = ?, firstName = ?, gender = ?, birthDate = ?, hireDate = ?, sepDate = ?, stamp = ?
     WHERE empNo = ?`
  ).run(
    lastName.trim(),
    firstName.trim(),
    gender.trim().toUpperCase(),
    birthDate.trim(),
    hireDate.trim(),
    sepDate ? sepDate.trim() : null,
    stamp,
    trimmedNo
  );

  return {
    empNo: trimmedNo,
    lastName: lastName.trim(),
    firstName: firstName.trim(),
    gender: gender.trim().toUpperCase(),
    birthDate: birthDate.trim(),
    hireDate: hireDate.trim(),
    sepDate: sepDate ? sepDate.trim() : null,
    status: existing.status,
    stamp,
  };
}

export async function softDeleteEmployee({
  empNo,
  actor = 'system',
}: {
  empNo: string;
  actor?: string;
}): Promise<EmployeeRecord> {
  if (isSupabaseConfigured()) {
    const data = await setSupabaseDeletedState(
      'employee',
      { empno: empNo.trim() },
      true,
      actor
    );
    return {
      empNo: data.empno,
      lastName: data.lastname ?? null,
      firstName: data.firstname ?? null,
      gender: data.gender ?? null,
      birthDate: data.birthdate ?? null,
      hireDate: data.hiredate ?? null,
      sepDate: data.sepdate ?? null,
      status: 'Inactive',
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedNo = empNo.trim();
  const existing = db.prepare('SELECT * FROM EMPLOYEE WHERE empNo = ?').get(trimmedNo) as any;
  if (!existing) {
    const err = new Error('Employee not found');
    (err as any).status = 404;
    throw err;
  }

  if (existing.status === 'Inactive') {
    const err = new Error('Employee is already inactive');
    (err as any).status = 400;
    throw err;
  }

  const stamp = formatJobStamp('DELETED', actor);

  try {
    db.prepare("UPDATE EMPLOYEE SET status = 'Inactive', stamp = ? WHERE empNo = ?").run(
      stamp,
      trimmedNo
    );
  } catch (error) {
    throwSqliteTriggerConflict(error);
  }

  return {
    empNo: trimmedNo,
    lastName: existing.lastName ?? null,
    firstName: existing.firstName ?? null,
    gender: existing.gender ?? null,
    birthDate: existing.birthDate ?? null,
    hireDate: existing.hireDate ?? null,
    sepDate: existing.sepDate || null,
    status: 'Inactive',
    stamp,
  };
}

export async function restoreEmployee({
  empNo,
  actor = 'system',
}: {
  empNo: string;
  actor?: string;
}): Promise<EmployeeRecord> {
  if (isSupabaseConfigured()) {
    const data = await setSupabaseDeletedState(
      'employee',
      { empno: empNo.trim() },
      false,
      actor
    );
    return {
      empNo: data.empno,
      lastName: data.lastname ?? null,
      firstName: data.firstname ?? null,
      gender: data.gender ?? null,
      birthDate: data.birthdate ?? null,
      hireDate: data.hiredate ?? null,
      sepDate: data.sepdate ?? null,
      status: 'Active',
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedNo = empNo.trim();
  const existing = db.prepare('SELECT * FROM EMPLOYEE WHERE empNo = ?').get(trimmedNo) as any;
  if (!existing) {
    const err = new Error('Employee not found');
    (err as any).status = 404;
    throw err;
  }

  if (existing.status === 'Active') {
    const err = new Error('Employee is already active');
    (err as any).status = 400;
    throw err;
  }

  const stamp = formatJobStamp('EDITED', actor);

  db.prepare("UPDATE EMPLOYEE SET status = 'Active', stamp = ? WHERE empNo = ?").run(
    stamp,
    trimmedNo
  );

  return {
    empNo: trimmedNo,
    lastName: existing.lastName ?? null,
    firstName: existing.firstName ?? null,
    gender: existing.gender ?? null,
    birthDate: existing.birthDate ?? null,
    hireDate: existing.hireDate ?? null,
    sepDate: existing.sepDate || null,
    status: 'Active',
    stamp,
  };
}

export interface JobHistoryRecord {
  empNo: string;
  jobCode: string;
  jobDesc?: string | null;
  effDate: string;
  salary: number;
  deptCode: string | null;
  deptName?: string | null;
  status?: string;
  stamp?: string;
}

export interface JobHistoryListResult {
  history: JobHistoryRecord[];
  total: number;
  counts?: {
    active: number;
    inactive: number;
    all: number;
  };
}

export async function getJobHistory({
  empNo,
  status,
  role = 'Admin',
}: {
  empNo: string;
  status?: string;
  role?: string;
}): Promise<JobHistoryListResult> {
  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const trimmedNo = empNo.trim();
    const { data: employee, error: employeeError } = await supabase
      .from('employee')
      .select('empno')
      .eq('empno', trimmedNo)
      .maybeSingle();
    if (employeeError) throw new Error(`Employee lookup failed: ${employeeError.message}`);
    if (!employee) throw Object.assign(new Error('Employee not found'), { status: 404 });

    const [{ data: historyRows, error: historyError }, { data: jobs, error: jobsError }, { data: departments, error: departmentsError }] =
      await Promise.all([
        supabase
          .from('jobhistory')
          .select('empno, jobcode, effdate, salary, deptcode, is_deleted, stamp')
          .eq('empno', trimmedNo)
          .order('effdate', { ascending: false }),
        supabase.from('job').select('jobcode, jobdesc'),
        supabase.from('department').select('deptcode, deptname'),
      ]);
    if (historyError) throw new Error(`Job history query failed: ${historyError.message}`);
    if (jobsError) throw new Error(`Job lookup failed: ${jobsError.message}`);
    if (departmentsError) throw new Error(`Department lookup failed: ${departmentsError.message}`);
    const normalizedStatus = String(status || '').trim().toLowerCase();
    const filteredHistory = (historyRows || []).filter((row: any) => {
      if (role === 'User' || !['inactive', 'all'].includes(normalizedStatus)) return !row.is_deleted;
      if (normalizedStatus === 'inactive') return row.is_deleted;
      return true;
    });
    const jobMap = new Map((jobs || []).map((row: any) => [row.jobcode, row.jobdesc]));
    const departmentMap = new Map((departments || []).map((row: any) => [row.deptcode, row.deptname]));
    const history = filteredHistory.map((row: any) => ({
      empNo: row.empno,
      jobCode: row.jobcode,
      jobDesc: jobMap.get(row.jobcode) ?? null,
      effDate: row.effdate,
      salary: Number(row.salary),
      deptCode: row.deptcode ?? null,
      deptName: row.deptcode ? departmentMap.get(row.deptcode) ?? null : null,
      ...(role === 'User' ? {} : { status: mapStatus(row.is_deleted), stamp: row.stamp }),
    }));
    if (role === 'User') return { history, total: history.length };
    const active = (historyRows || []).filter((row: any) => !row.is_deleted).length;
    const inactive = (historyRows || []).length - active;
    return { history, total: history.length, counts: { active, inactive, all: active + inactive } };
  }
  const db = getSqliteDb();
  const trimmedNo = empNo.trim();

  const emp = db.prepare('SELECT empNo FROM EMPLOYEE WHERE empNo = ?').get(trimmedNo);
  if (!emp) {
    const err = new Error('Employee not found');
    (err as any).status = 404;
    throw err;
  }

  const isStandardUser = role === 'User';
  let query = `
    SELECT jh.empNo, jh.jobCode, j.jobDesc, jh.effDate, jh.salary, jh.deptCode, d.deptName, jh.status, jh.stamp
    FROM JOBHISTORY jh
    LEFT JOIN JOB j ON j.jobCode = jh.jobCode
    LEFT JOIN DEPARTMENT d ON d.deptCode = jh.deptCode
    WHERE jh.empNo = ?
  `;

  if (isStandardUser) {
    query += " AND jh.status = 'Active'";
  } else {
    const normalizedStatus = String(status || '').trim().toLowerCase();
    if (normalizedStatus === 'inactive') {
      query += " AND jh.status = 'Inactive'";
    } else if (normalizedStatus !== 'all') {
      query += " AND jh.status = 'Active'";
    }
  }

  query += ' ORDER BY jh.effDate DESC';

  const rows = db.prepare(query).all(trimmedNo) as any[];
  const history: JobHistoryRecord[] = rows.map((r) => {
    const base: JobHistoryRecord = {
      empNo: r.empNo,
      jobCode: r.jobCode,
      jobDesc: r.jobDesc ?? null,
      effDate: r.effDate,
      salary: Number(r.salary),
      deptCode: r.deptCode ?? null,
      deptName: r.deptName ?? null,
    };
    if (isStandardUser) return base;
    return { ...base, status: r.status, stamp: r.stamp };
  });

  if (isStandardUser) {
    return { history, total: history.length };
  }

  const countRows = db
    .prepare('SELECT status, COUNT(*) as count FROM JOBHISTORY WHERE empNo = ? GROUP BY status')
    .all(trimmedNo) as any[];
  let active = 0;
  let inactive = 0;
  for (const row of countRows) {
    if (row.status === 'Active') active = Number(row.count || 0);
    else if (row.status === 'Inactive') inactive = Number(row.count || 0);
  }

  return {
    history,
    total: history.length,
    counts: { active, inactive, all: active + inactive },
  };
}

export async function createJobHistory({
  empNo,
  jobCode,
  deptCode,
  effDate,
  salary,
  actor = 'system',
}: {
  empNo: string;
  jobCode: string;
  deptCode: string;
  effDate: string;
  salary: number;
  actor?: string;
}): Promise<JobHistoryRecord> {
  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const trimmedEmp = empNo.trim();
    const trimmedJob = jobCode.trim();
    const trimmedDept = deptCode.trim();
    const trimmedDate = effDate.trim();
    const [{ data: employee, error: employeeError }, { data: job, error: jobError }, { data: department, error: departmentError }] =
      await Promise.all([
        supabase.from('employee').select('empno').eq('empno', trimmedEmp).maybeSingle(),
        supabase.from('job').select('jobcode, is_deleted').eq('jobcode', trimmedJob).maybeSingle(),
        supabase.from('department').select('deptcode, is_deleted').eq('deptcode', trimmedDept).maybeSingle(),
      ]);
    if (employeeError) throw new Error(employeeError.message);
    if (jobError) throw new Error(jobError.message);
    if (departmentError) throw new Error(departmentError.message);
    if (!employee) throw Object.assign(new Error('Employee not found'), { status: 404 });
    if (!job || job.is_deleted) throw Object.assign(new Error(`Active job '${trimmedJob}' not found`), { status: 400 });
    if (!department || department.is_deleted) throw Object.assign(new Error(`Active department '${trimmedDept}' not found`), { status: 400 });
    const stamp = formatJobStamp('CREATED', actor);
    const { data, error } = await supabase
      .from('jobhistory')
      .insert({
        empno: trimmedEmp,
        jobcode: trimmedJob,
        deptcode: trimmedDept,
        effdate: trimmedDate,
        salary,
        is_deleted: false,
        stamp,
      })
      .select('empno, jobcode, effdate, salary, deptcode, stamp')
      .single();
    if (error) throwSupabaseWriteError(error);
    return {
      empNo: data.empno,
      jobCode: data.jobcode,
      effDate: data.effdate,
      salary: Number(data.salary),
      deptCode: data.deptcode,
      status: 'Active',
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedEmp = empNo.trim();
  const trimmedJob = jobCode.trim();
  const trimmedDept = deptCode.trim();
  const trimmedDate = effDate.trim();

  if (!db.prepare('SELECT empNo FROM EMPLOYEE WHERE empNo = ?').get(trimmedEmp)) {
    const err = new Error('Employee not found');
    (err as any).status = 404;
    throw err;
  }

  const jobRow = db.prepare('SELECT status FROM JOB WHERE jobCode = ?').get(trimmedJob) as any;
  if (!jobRow || jobRow.status !== 'Active') {
    const err = new Error(`Active job '${trimmedJob}' not found`);
    (err as any).status = 400;
    throw err;
  }

  const deptRow = db.prepare('SELECT status FROM DEPARTMENT WHERE deptCode = ?').get(trimmedDept) as any;
  if (!deptRow || deptRow.status !== 'Active') {
    const err = new Error(`Active department '${trimmedDept}' not found`);
    (err as any).status = 400;
    throw err;
  }

  const dup = db
    .prepare('SELECT 1 FROM JOBHISTORY WHERE empNo = ? AND jobCode = ? AND effDate = ?')
    .get(trimmedEmp, trimmedJob, trimmedDate);
  if (dup) {
    const err = new Error(`Job history entry for (${trimmedEmp}, ${trimmedJob}, ${trimmedDate}) already exists`);
    (err as any).status = 409;
    throw err;
  }

  const stamp = formatJobStamp('CREATED', actor);

  db.prepare(
    `INSERT INTO JOBHISTORY (empNo, jobCode, effDate, salary, deptCode, status, stamp)
     VALUES (?, ?, ?, ?, ?, 'Active', ?)`
  ).run(trimmedEmp, trimmedJob, trimmedDate, salary, trimmedDept, stamp);

  return {
    empNo: trimmedEmp,
    jobCode: trimmedJob,
    effDate: trimmedDate,
    salary,
    deptCode: trimmedDept,
    status: 'Active',
    stamp,
  };
}

export async function updateJobHistory({
  empNo,
  jobCode,
  effDate,
  newJobCode = jobCode,
  newEffDate = effDate,
  deptCode,
  salary,
  actor = 'system',
}: {
  empNo: string;
  jobCode: string;
  effDate: string;
  newJobCode?: string;
  newEffDate?: string;
  deptCode: string;
  salary: number;
  actor?: string;
}): Promise<JobHistoryRecord> {
  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const trimmedEmp = empNo.trim();
    const trimmedJob = jobCode.trim();
    const trimmedDate = effDate.trim();
    const updatedJob = newJobCode.trim();
    const updatedDate = newEffDate.trim();
    const trimmedDept = deptCode.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(updatedDate)) {
      throw Object.assign(new Error('effDate must use YYYY-MM-DD format'), { status: 400 });
    }
    const [{ data: existing, error: existingError }, { data: job, error: jobError }, { data: department, error: departmentError }] =
      await Promise.all([
        supabase
          .from('jobhistory')
          .select('is_deleted')
          .eq('empno', trimmedEmp)
          .eq('jobcode', trimmedJob)
          .eq('effdate', trimmedDate)
          .maybeSingle(),
        supabase.from('job').select('is_deleted').eq('jobcode', updatedJob).maybeSingle(),
        supabase.from('department').select('is_deleted').eq('deptcode', trimmedDept).maybeSingle(),
      ]);
    if (existingError) throw new Error(existingError.message);
    if (jobError) throw new Error(jobError.message);
    if (departmentError) throw new Error(departmentError.message);
    if (!existing) throw Object.assign(new Error('Job history record not found'), { status: 404 });
    if (!job || job.is_deleted) throw Object.assign(new Error(`Active job '${updatedJob}' not found`), { status: 400 });
    if (!department || department.is_deleted) throw Object.assign(new Error(`Active department '${trimmedDept}' not found`), { status: 400 });
    const stamp = formatJobStamp('EDITED', actor);
    const { data, error } = await supabase
      .from('jobhistory')
      .update({ jobcode: updatedJob, effdate: updatedDate, deptcode: trimmedDept, salary, stamp })
      .eq('empno', trimmedEmp)
      .eq('jobcode', trimmedJob)
      .eq('effdate', trimmedDate)
      .select('empno, jobcode, effdate, salary, deptcode, is_deleted, stamp')
      .maybeSingle();
    if (error) throwSupabaseWriteError(error);
    if (!data) throw Object.assign(new Error('Job history record not found'), { status: 404 });
    return {
      empNo: data.empno,
      jobCode: data.jobcode,
      effDate: data.effdate,
      salary: Number(data.salary),
      deptCode: data.deptcode,
      status: mapStatus(data.is_deleted),
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedEmp = empNo.trim();
  const trimmedJob = jobCode.trim();
  const trimmedDate = effDate.trim();
  const updatedJob = newJobCode.trim();
  const updatedDate = newEffDate.trim();
  const trimmedDept = deptCode.trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(updatedDate)) {
    const err = new Error('effDate must use YYYY-MM-DD format');
    (err as any).status = 400;
    throw err;
  }

  const jobRow = db.prepare('SELECT status FROM JOB WHERE jobCode = ?').get(updatedJob) as any;
  if (!jobRow || jobRow.status !== 'Active') {
    const err = new Error(`Active job '${updatedJob}' not found`);
    (err as any).status = 400;
    throw err;
  }

  const deptRow = db.prepare('SELECT status FROM DEPARTMENT WHERE deptCode = ?').get(trimmedDept) as any;
  if (!deptRow || deptRow.status !== 'Active') {
    const err = new Error(`Active department '${trimmedDept}' not found`);
    (err as any).status = 400;
    throw err;
  }

  const existing = db
    .prepare('SELECT * FROM JOBHISTORY WHERE empNo = ? AND jobCode = ? AND effDate = ?')
    .get(trimmedEmp, trimmedJob, trimmedDate) as any;
  if (!existing) {
    const err = new Error('Job history record not found');
    (err as any).status = 404;
    throw err;
  }

  if (updatedJob !== trimmedJob || updatedDate !== trimmedDate) {
    const duplicate = db
      .prepare('SELECT 1 FROM JOBHISTORY WHERE empNo = ? AND jobCode = ? AND effDate = ?')
      .get(trimmedEmp, updatedJob, updatedDate);
    if (duplicate) {
      const err = new Error(`Job history entry for (${trimmedEmp}, ${updatedJob}, ${updatedDate}) already exists`);
      (err as any).status = 409;
      throw err;
    }
  }

  const stamp = formatJobStamp('EDITED', actor);

  db.prepare(
    'UPDATE JOBHISTORY SET jobCode = ?, effDate = ?, salary = ?, deptCode = ?, stamp = ? WHERE empNo = ? AND jobCode = ? AND effDate = ?'
  ).run(updatedJob, updatedDate, salary, trimmedDept, stamp, trimmedEmp, trimmedJob, trimmedDate);

  return {
    empNo: trimmedEmp,
    jobCode: updatedJob,
    effDate: updatedDate,
    salary,
    deptCode: trimmedDept,
    status: existing.status,
    stamp,
  };
}

export async function softDeleteJobHistory({
  empNo,
  jobCode,
  effDate,
  actor = 'system',
}: {
  empNo: string;
  jobCode: string;
  effDate: string;
  actor?: string;
}): Promise<JobHistoryRecord> {
  if (isSupabaseConfigured()) {
    const data = await setSupabaseDeletedState(
      'jobhistory',
      { empno: empNo.trim(), jobcode: jobCode.trim(), effdate: effDate.trim() },
      true,
      actor
    );
    return {
      empNo: data.empno,
      jobCode: data.jobcode,
      effDate: data.effdate,
      salary: Number(data.salary),
      deptCode: data.deptcode ?? null,
      status: 'Inactive',
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedEmp = empNo.trim();
  const trimmedJob = jobCode.trim();
  const trimmedDate = effDate.trim();

  const existing = db
    .prepare('SELECT * FROM JOBHISTORY WHERE empNo = ? AND jobCode = ? AND effDate = ?')
    .get(trimmedEmp, trimmedJob, trimmedDate) as any;
  if (!existing) {
    const err = new Error('Job history record not found');
    (err as any).status = 404;
    throw err;
  }

  if (existing.status === 'Inactive') {
    const err = new Error('Job history record is already inactive');
    (err as any).status = 400;
    throw err;
  }

  const stamp = formatJobStamp('DELETED', actor);

  db.prepare(
    "UPDATE JOBHISTORY SET status = 'Inactive', stamp = ? WHERE empNo = ? AND jobCode = ? AND effDate = ?"
  ).run(stamp, trimmedEmp, trimmedJob, trimmedDate);

  return {
    empNo: trimmedEmp,
    jobCode: trimmedJob,
    effDate: trimmedDate,
    salary: Number(existing.salary),
    deptCode: existing.deptCode ?? null,
    status: 'Inactive',
    stamp,
  };
}

export async function restoreJobHistory({
  empNo,
  jobCode,
  effDate,
  actor = 'system',
}: {
  empNo: string;
  jobCode: string;
  effDate: string;
  actor?: string;
}): Promise<JobHistoryRecord> {
  if (isSupabaseConfigured()) {
    const data = await setSupabaseDeletedState(
      'jobhistory',
      { empno: empNo.trim(), jobcode: jobCode.trim(), effdate: effDate.trim() },
      false,
      actor
    );
    return {
      empNo: data.empno,
      jobCode: data.jobcode,
      effDate: data.effdate,
      salary: Number(data.salary),
      deptCode: data.deptcode ?? null,
      status: 'Active',
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedEmp = empNo.trim();
  const trimmedJob = jobCode.trim();
  const trimmedDate = effDate.trim();

  const existing = db
    .prepare('SELECT * FROM JOBHISTORY WHERE empNo = ? AND jobCode = ? AND effDate = ?')
    .get(trimmedEmp, trimmedJob, trimmedDate) as any;
  if (!existing) {
    const err = new Error('Job history record not found');
    (err as any).status = 404;
    throw err;
  }

  if (existing.status === 'Active') {
    const err = new Error('Job history record is already active');
    (err as any).status = 400;
    throw err;
  }

  const stamp = formatJobStamp('EDITED', actor);

  db.prepare(
    "UPDATE JOBHISTORY SET status = 'Active', stamp = ? WHERE empNo = ? AND jobCode = ? AND effDate = ?"
  ).run(stamp, trimmedEmp, trimmedJob, trimmedDate);

  return {
    empNo: trimmedEmp,
    jobCode: trimmedJob,
    effDate: trimmedDate,
    salary: Number(existing.salary),
    deptCode: existing.deptCode ?? null,
    status: 'Active',
    stamp,
  };
}

export interface SaleRecord {
  transNo: string;
  salesDate: string;
  custNo: string;
  custName?: string | null;
  empNo: string;
  empName?: string | null;
  employeeName?: string | null;
  total?: number;
  totalAmount?: number;
  status?: string;
  stamp?: string;
}

export interface SaleListResult {
  sales: SaleRecord[];
  total: number;
  counts?: {
    active: number;
    inactive: number;
    all: number;
  };
}

export async function getSales({
  search,
  status,
  role = 'Admin',
}: {
  search?: string;
  status?: string;
  role?: string;
} = {}): Promise<SaleListResult> {
  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const isStandardUser = role === 'User';
    const normalizedStatus = String(status || '').trim().toLowerCase();
    let salesQuery = supabase
      .from('sales')
      .select('transno, salesdate, custno, empno, is_deleted, stamp')
      .order('transno', { ascending: false });
    if (isStandardUser || !['inactive', 'all'].includes(normalizedStatus)) {
      salesQuery = salesQuery.eq('is_deleted', false);
    } else if (normalizedStatus === 'inactive') {
      salesQuery = salesQuery.eq('is_deleted', true);
    }
    const [
      { data: salesRows, error: salesError },
      { data: detailRows, error: detailError },
      { data: customerRows, error: customerError },
      { data: employeeRows, error: employeeError },
      { data: priceRows, error: priceError },
    ] = await Promise.all([
      salesQuery,
      supabase.from('salesdetail').select('transno, prodcode, quantity, is_deleted').eq('is_deleted', false),
      supabase.from('customer').select('custno, custname'),
      supabase.from('employee').select('empno, firstname, lastname'),
      supabase.from('pricehist').select('prodcode, unitprice, effdate').eq('is_deleted', false).order('effdate', { ascending: false }),
    ]);
    if (salesError) throw new Error(`Sales query failed: ${salesError.message}`);
    if (detailError) throw new Error(`Sales detail query failed: ${detailError.message}`);
    if (customerError) throw new Error(`Customer lookup failed: ${customerError.message}`);
    if (employeeError) throw new Error(`Employee lookup failed: ${employeeError.message}`);
    if (priceError) throw new Error(`Price lookup failed: ${priceError.message}`);
    const customerNames = new Map((customerRows || []).map((row: any) => [row.custno, row.custname]));
    const employeeNames = new Map((employeeRows || []).map((row: any) => [
      row.empno,
      [row.firstname, row.lastname].filter(Boolean).join(' ').trim() || null,
    ]));
    const salesByNumber = new Map((salesRows || []).map((row: any) => [row.transno, row]));
    const pricesByProduct = new Map<string, Array<{ effdate: string; unitprice: number }>>();
    for (const price of priceRows || []) {
      const entries = pricesByProduct.get(price.prodcode) || [];
      entries.push({ effdate: String(price.effdate), unitprice: Number(price.unitprice) });
      pricesByProduct.set(price.prodcode, entries);
    }
    const totals = new Map<string, number>();
    for (const detail of detailRows || []) {
      const sale: any = salesByNumber.get(detail.transno);
      if (!sale) continue;
      const price = (pricesByProduct.get(detail.prodcode) || [])
        .find((entry) => entry.effdate <= String(sale.salesdate));
      totals.set(
        detail.transno,
        (totals.get(detail.transno) || 0) + Number(detail.quantity || 0) * (price?.unitprice || 0)
      );
    }
    const sales = (salesRows || []).map((row: any) => {
      const empName = employeeNames.get(row.empno) ?? null;
      const totalAmount = Math.round((totals.get(row.transno) || 0) * 100) / 100;
      const base = {
        transNo: row.transno,
        salesDate: row.salesdate,
        custNo: row.custno,
        custName: customerNames.get(row.custno) ?? null,
        empNo: row.empno,
        empName,
        employeeName: empName,
        total: totalAmount,
        totalAmount,
      };
      return isStandardUser ? base : { ...base, status: mapStatus(row.is_deleted), stamp: row.stamp };
    }).filter((sale: any) => {
      if (!search?.trim()) return true;
      const term = search.trim().toLowerCase();
      return [sale.transNo, sale.custName, sale.empName]
        .some((value) => String(value || '').toLowerCase().includes(term));
    });
    if (isStandardUser) return { sales, total: sales.length };
    const { data: allSales, error: countError } = await supabase.from('sales').select('is_deleted');
    if (countError) throw new Error(`Sales counts query failed: ${countError.message}`);
    const active = (allSales || []).filter((row: any) => !row.is_deleted).length;
    const inactive = (allSales || []).length - active;
    return { sales, total: sales.length, counts: { active, inactive, all: active + inactive } };
  }
  const db = getSqliteDb();
  const isStandardUser = role === 'User';

  let query = `
    SELECT s.transNo, s.salesDate, s.custNo, c.custName, s.empNo,
           e.firstName, e.lastName, s.status, s.stamp,
           ROUND(COALESCE((
             SELECT SUM(sd.quantity * COALESCE((
               SELECT ph.unitPrice
               FROM PRICEHIST ph
               WHERE ph.prodCode = sd.prodCode
                 AND ph.status = 'Active'
                 AND ph.effDate <= s.salesDate
               ORDER BY ph.effDate DESC
               LIMIT 1
             ), 0))
             FROM SALESDETAIL sd
             WHERE sd.transNo = s.transNo AND sd.status = 'Active'
           ), 0), 2) AS totalAmount
    FROM SALES s
    LEFT JOIN CUSTOMER c ON c.custNo = s.custNo
    LEFT JOIN EMPLOYEE e ON e.empNo = s.empNo
  `;

  const whereClauses: string[] = [];
  const params: any[] = [];

  if (isStandardUser) {
    whereClauses.push("s.status = 'Active'");
  } else {
    const normalizedStatus = String(status || '').trim().toLowerCase();
    if (normalizedStatus === 'inactive') {
      whereClauses.push("s.status = 'Inactive'");
    } else if (normalizedStatus !== 'all') {
      whereClauses.push("s.status = 'Active'");
    }
  }

  if (search && search.trim().length > 0) {
    const pattern = `%${search.trim().toLowerCase()}%`;
    whereClauses.push(
      "(LOWER(s.transNo) LIKE ? OR LOWER(COALESCE(c.custName, '')) LIKE ? OR LOWER(COALESCE(e.firstName, '')) LIKE ? OR LOWER(COALESCE(e.lastName, '')) LIKE ?)"
    );
    params.push(pattern, pattern, pattern, pattern);
  }

  if (whereClauses.length > 0) {
    query += ' WHERE ' + whereClauses.join(' AND ');
  }

  query += ' ORDER BY s.transNo DESC';

  const rows = db.prepare(query).all(...params) as any[];
  const sales: SaleRecord[] = rows.map((r) => {
    const empName = [r.firstName, r.lastName].filter(Boolean).join(' ').trim() || null;
    const totalVal = Number(r.totalAmount || 0);
    const base: SaleRecord = {
      transNo: r.transNo,
      salesDate: r.salesDate,
      custNo: r.custNo,
      custName: r.custName ?? null,
      empNo: r.empNo,
      empName,
      employeeName: empName,
      total: totalVal,
      totalAmount: totalVal,
    };
    if (isStandardUser) return base;
    return { ...base, status: r.status, stamp: r.stamp };
  });

  if (isStandardUser) {
    return { sales, total: sales.length };
  }

  const countRows = db.prepare('SELECT status, COUNT(*) as count FROM SALES GROUP BY status').all() as any[];
  let active = 0;
  let inactive = 0;
  for (const row of countRows) {
    if (row.status === 'Active') active = Number(row.count || 0);
    else if (row.status === 'Inactive') inactive = Number(row.count || 0);
  }

  return {
    sales,
    total: sales.length,
    counts: { active, inactive, all: active + inactive },
  };
}

export async function getNextSaleTransactionNumber(): Promise<string> {
  if (isSupabaseConfigured()) {
    const { data, error } = await requireSupabaseClient().rpc('next_sales_transno');
    if (error) throw new Error(`Transaction number reservation failed: ${error.message}`);
    if (typeof data !== 'string' || !/^TR\d{6,}$/.test(data)) {
      throw new Error('Transaction number reservation returned an invalid value.');
    }
    return data;
  }
  const latestRow = getSqliteDb().prepare('SELECT transNo FROM SALES ORDER BY transNo DESC LIMIT 1').get() as any;
  const match = latestRow?.transNo ? String(latestRow.transNo).match(/^([A-Za-z-]+?)(\d+)$/) : null;
  return match
    ? `${match[1]}${String(Number(match[2]) + 1).padStart(match[2].length, '0')}`
    : 'TR000001';
}

export async function createSale({
  salesDate,
  custNo,
  empNo,
  transNo: requestedTransNo,
  actor = 'system',
}: {
  salesDate: string;
  custNo: string;
  empNo: string;
  transNo?: string;
  actor?: string;
}): Promise<SaleRecord> {
  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const trimmedCust = custNo.trim();
    const trimmedEmp = empNo.trim();
    const trimmedDate = salesDate.trim();
    const [{ data: customer, error: customerError }, { data: employee, error: employeeError }] =
      await Promise.all([
        supabase.from('customer').select('custno, custname, is_deleted').eq('custno', trimmedCust).maybeSingle(),
        supabase.from('employee').select('empno, is_deleted, sepdate').eq('empno', trimmedEmp).maybeSingle(),
      ]);
    if (customerError) throw new Error(customerError.message);
    if (employeeError) throw new Error(employeeError.message);
    if (!customer || customer.is_deleted) {
      throw Object.assign(new Error(`Active customer '${trimmedCust}' not found`), { status: 400 });
    }
    if (!employee || employee.is_deleted || employee.sepdate) {
      throw Object.assign(new Error(`Active employee '${trimmedEmp}' not found`), { status: 400 });
    }
    const stamp = formatJobStamp('CREATED', actor);
    let data: any = null;
    let insertError: any = null;
    const reservedTransNo = requestedTransNo || await getNextSaleTransactionNumber();
    if (!/^TR\d{6,}$/.test(reservedTransNo)) {
      throw Object.assign(new Error('Invalid transaction number'), { status: 400 });
    }
    for (let attempt = 0; attempt < (requestedTransNo ? 1 : 5); attempt++) {
      const transNo = attempt === 0 ? reservedTransNo : await getNextSaleTransactionNumber();
      const result = await supabase
        .from('sales')
        .insert({
          transno: transNo,
          salesdate: trimmedDate,
          custno: trimmedCust,
          empno: trimmedEmp,
          is_deleted: false,
          stamp,
        })
        .select('transno, salesdate, custno, empno, is_deleted, stamp')
        .single();
      data = result.data;
      insertError = result.error;
      if (!insertError || insertError.code !== '23505') break;
    }
    if (insertError) throwSupabaseWriteError(insertError);
    if (!data) throw new Error('Sale creation returned no record from PostgreSQL.');
    return {
      transNo: data.transno,
      salesDate: data.salesdate,
      custNo: data.custno,
      custName: customer.custname,
      empNo: data.empno,
      status: 'Active',
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedCust = custNo.trim();
  const trimmedEmp = empNo.trim();
  const trimmedDate = salesDate.trim();

  const custRow = db.prepare('SELECT custNo, custName, status FROM CUSTOMER WHERE custNo = ?').get(trimmedCust) as any;
  if (!custRow || custRow.status !== 'Active') {
    const err = new Error(`Active customer '${trimmedCust}' not found`);
    (err as any).status = 400;
    throw err;
  }

  const empRow = db.prepare('SELECT empNo, status FROM EMPLOYEE WHERE empNo = ?').get(trimmedEmp) as any;
  if (!empRow || empRow.status !== 'Active') {
    const err = new Error(`Active employee '${trimmedEmp}' not found`);
    (err as any).status = 400;
    throw err;
  }

  const transNo = requestedTransNo || await getNextSaleTransactionNumber();

  const stamp = formatJobStamp('CREATED', actor);

  db.prepare(
    `INSERT INTO SALES (transNo, salesDate, custNo, empNo, status, stamp)
     VALUES (?, ?, ?, ?, 'Active', ?)`
  ).run(transNo, trimmedDate, trimmedCust, trimmedEmp, stamp);

  return {
    transNo,
    salesDate: trimmedDate,
    custNo: trimmedCust,
    custName: custRow.custName ?? null,
    empNo: trimmedEmp,
    status: 'Active',
    stamp,
  };
}

export async function updateSale({
  transNo,
  salesDate,
  custNo,
  empNo,
  actor = 'system',
}: {
  transNo: string;
  salesDate: string;
  custNo: string;
  empNo: string;
  actor?: string;
}): Promise<SaleRecord> {
  const fail = (message: string, status = 400): never => {
    throw Object.assign(new Error(message), { status });
  };
  // A new sales date reprices every line, so it must not leave lines unpriced or the sale overpaid.
  const assertTotalCoversPayments = (total: number, paid: number) => {
    if (Math.round(total * 100) < Math.round(paid * 100)) {
      fail(`Cannot change sales date: new total (${total}) is below the amount already paid (${paid})`, 409);
    }
  };

  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const { data: sale, error: saleError } = await supabase
      .from('sales')
      .select('salesdate, custno, empno, is_deleted')
      .eq('transno', transNo)
      .maybeSingle();
    if (saleError) throw new Error(saleError.message);
    if (!sale) return fail('Sale transaction not found', 404);
    if (sale.is_deleted) fail('Cannot edit an inactive sale');

    if (custNo !== sale.custno) {
      const { data: customer, error } = await supabase
        .from('customer').select('is_deleted').eq('custno', custNo).maybeSingle();
      if (error) throw new Error(error.message);
      if (!customer || customer.is_deleted) fail(`Active customer '${custNo}' not found`);
      const { data: payments, error: paymentError } = await supabase
        .from('payment').select('orno').eq('transno', transNo).eq('is_deleted', false).limit(1);
      if (paymentError) throw new Error(paymentError.message);
      if (payments?.length) fail('Cannot change the customer of a sale that has payments', 409);
    }
    if (empNo !== sale.empno) {
      const { data: employee, error } = await supabase
        .from('employee').select('is_deleted, sepdate').eq('empno', empNo).maybeSingle();
      if (error) throw new Error(error.message);
      if (!employee || employee.is_deleted || employee.sepdate) fail(`Active employee '${empNo}' not found`);
    }
    if (salesDate !== String(sale.salesdate).slice(0, 10)) {
      const { data: lines, error } = await supabase
        .from('salesdetail').select('prodcode').eq('transno', transNo).eq('is_deleted', false);
      if (error) throw new Error(error.message);
      for (const line of lines || []) {
        if ((await getSupabasePriceAsOf(supabase, line.prodcode, salesDate)) === null) {
          fail(`Product '${line.prodcode}' has no price on or before ${salesDate}`);
        }
      }
      const balance = await getSupabaseSaleBalance(supabase, transNo, salesDate);
      assertTotalCoversPayments(balance.totalAmount, balance.totalPaid);
    }

    const stamp = formatJobStamp('EDITED', actor);
    const { data, error } = await supabase
      .from('sales')
      .update({ salesdate: salesDate, custno: custNo, empno: empNo, stamp })
      .eq('transno', transNo)
      .select('transno, salesdate, custno, empno, stamp')
      .single();
    if (error) throwSupabaseWriteError(error);
    return { transNo: data.transno, salesDate: data.salesdate, custNo: data.custno, empNo: data.empno, status: 'Active', stamp: data.stamp };
  }

  const db = getSqliteDb();
  setAuditActor(actor);

  const sale = db.prepare('SELECT salesDate, custNo, empNo, status FROM SALES WHERE transNo = ?').get(transNo) as any;
  if (!sale) return fail('Sale transaction not found', 404);
  if (sale.status !== 'Active') fail('Cannot edit an inactive sale');

  if (custNo !== sale.custNo) {
    const customer = db.prepare('SELECT status FROM CUSTOMER WHERE custNo = ?').get(custNo) as any;
    if (customer?.status !== 'Active') fail(`Active customer '${custNo}' not found`);
    if (db.prepare("SELECT 1 FROM PAYMENT WHERE transNo = ? AND status = 'Active'").get(transNo)) {
      fail('Cannot change the customer of a sale that has payments', 409);
    }
  }
  if (empNo !== sale.empNo) {
    const employee = db.prepare('SELECT status FROM EMPLOYEE WHERE empNo = ?').get(empNo) as any;
    if (employee?.status !== 'Active') fail(`Active employee '${empNo}' not found`);
  }
  if (salesDate !== sale.salesDate) {
    const unpriced = db.prepare(
      `SELECT sd.prodCode FROM SALESDETAIL sd
       WHERE sd.transNo = ? AND sd.status = 'Active' AND NOT EXISTS (
         SELECT 1 FROM PRICEHIST ph
         WHERE ph.prodCode = sd.prodCode AND ph.status = 'Active' AND ph.effDate <= ?
       )`
    ).get(transNo, salesDate) as any;
    if (unpriced) fail(`Product '${unpriced.prodCode}' has no price on or before ${salesDate}`);
    const balance = getSqliteSaleBalance(db, transNo, salesDate);
    assertTotalCoversPayments(balance.totalAmount, balance.totalPaid);
  }

  const stamp = formatJobStamp('EDITED', actor);
  db.prepare('UPDATE SALES SET salesDate = ?, custNo = ?, empNo = ?, stamp = ? WHERE transNo = ?')
    .run(salesDate, custNo, empNo, stamp, transNo);
  return { transNo, salesDate, custNo, empNo, status: 'Active', stamp };
}

export interface SaleDetailRecord {
  transNo: string;
  prodCode: string;
  description?: string | null;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  status?: string;
  stamp?: string;
}

export async function getSaleDetails({
  transNo,
  status,
  role = 'Admin',
}: {
  transNo: string;
  status?: string;
  role?: string;
}) {
  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const trimmedTrans = transNo.trim();
    if (!trimmedTrans) throw Object.assign(new Error('Transaction number is required'), { status: 400 });
    const { data: sale, error: saleError } = await supabase
      .from('sales')
      .select('transno, salesdate, is_deleted')
      .eq('transno', trimmedTrans)
      .maybeSingle();
    if (saleError) throw new Error(saleError.message);
    if (!sale || (role === 'User' && sale.is_deleted)) {
      throw Object.assign(new Error('Sale transaction not found'), { status: 404 });
    }
    const [{ data: details, error: detailsError }, { data: products, error: productsError }] =
      await Promise.all([
        supabase
          .from('salesdetail')
          .select('transno, prodcode, quantity, is_deleted, stamp')
          .eq('transno', trimmedTrans)
          .order('prodcode'),
        supabase.from('product').select('prodcode, description'),
      ]);
    if (detailsError) throw new Error(detailsError.message);
    if (productsError) throw new Error(productsError.message);
    const productNames = new Map((products || []).map((row: any) => [row.prodcode, row.description]));
    const normalizedStatus = String(status || '').trim().toLowerCase();
    const rows = (details || []).filter((row: any) => {
      if (role === 'User' || !['inactive', 'all'].includes(normalizedStatus)) return !row.is_deleted;
      if (normalizedStatus === 'inactive') return row.is_deleted;
      return true;
    });
    let totalAmount = 0;
    const result = await Promise.all(rows.map(async (row: any) => {
      const unitPrice = await getSupabasePriceAsOf(supabase, row.prodcode, String(sale.salesdate));
      const quantity = Number(row.quantity || 0);
      const lineTotal = Math.round(quantity * (unitPrice || 0) * 100) / 100;
      if (!row.is_deleted || role === 'User') totalAmount += lineTotal;
      const base = {
        transNo: row.transno,
        prodCode: row.prodcode,
        description: productNames.get(row.prodcode) ?? null,
        quantity,
        unitPrice: unitPrice || 0,
        lineTotal,
      };
      return role === 'User'
        ? base
        : { ...base, status: mapStatus(row.is_deleted), stamp: row.stamp };
    }));
    return {
      transNo: trimmedTrans,
      salesDate: sale.salesdate,
      details: result,
      total: result.length,
      totalAmount: Math.round(totalAmount * 100) / 100,
    };
  }
  const db = getSqliteDb();
  const trimmedTrans = transNo.trim();
  if (!trimmedTrans) {
    const err = new Error('Transaction number is required');
    (err as any).status = 400;
    throw err;
  }

  const saleRow = db.prepare('SELECT transNo, salesDate, status FROM SALES WHERE transNo = ?').get(trimmedTrans) as any;
  if (!saleRow) {
    const err = new Error('Sale transaction not found');
    (err as any).status = 404;
    throw err;
  }

  const isStandardUser = role === 'User';
  if (isStandardUser && saleRow.status === 'Inactive') {
    const err = new Error('Sale transaction not found');
    (err as any).status = 404;
    throw err;
  }

  const salesDate = saleRow.salesDate;

  let query = `
    SELECT sd.transNo, sd.prodCode, p.description, sd.quantity, sd.status, sd.stamp,
           COALESCE((
             SELECT ph.unitPrice
             FROM PRICEHIST ph
             WHERE ph.prodCode = sd.prodCode
               AND ph.status = 'Active'
               AND ph.effDate <= ?
             ORDER BY ph.effDate DESC
             LIMIT 1
           ), 0) AS unitPrice
    FROM SALESDETAIL sd
    LEFT JOIN PRODUCT p ON p.prodCode = sd.prodCode
    WHERE sd.transNo = ?
  `;

  if (isStandardUser) {
    query += " AND sd.status = 'Active'";
  } else {
    const normalizedStatus = String(status || '').trim().toLowerCase();
    if (normalizedStatus === 'inactive') {
      query += " AND sd.status = 'Inactive'";
    } else if (normalizedStatus !== 'all') {
      query += " AND sd.status = 'Active'";
    }
  }

  query += ' ORDER BY sd.prodCode ASC';

  const rows = db.prepare(query).all(salesDate, trimmedTrans) as any[];
  let totalAmount = 0;

  const details: SaleDetailRecord[] = rows.map((r) => {
    const qty = Number(r.quantity || 0);
    const unitPrice = Number(r.unitPrice || 0);
    const lineTotal = Math.round(qty * unitPrice * 100) / 100;
    if (r.status === 'Active' || isStandardUser) {
      totalAmount = Math.round((totalAmount + lineTotal) * 100) / 100;
    }

    const base: SaleDetailRecord = {
      transNo: r.transNo,
      prodCode: r.prodCode,
      description: r.description ?? null,
      quantity: qty,
      unitPrice,
      lineTotal,
    };

    if (isStandardUser) return base;
    return { ...base, status: r.status, stamp: r.stamp };
  });

  return {
    transNo: trimmedTrans,
    salesDate,
    details,
    total: details.length,
    totalAmount,
  };
}

export async function addSaleDetail({
  transNo,
  prodCode,
  quantity,
  actor = 'system',
}: {
  transNo: string;
  prodCode: string;
  quantity: number;
  actor?: string;
}): Promise<SaleDetailRecord> {
  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const trimmedTrans = transNo.trim();
    const trimmedProd = prodCode.trim();
    const { data: sale, error: saleError } = await supabase
      .from('sales')
      .select('salesdate, is_deleted')
      .eq('transno', trimmedTrans)
      .maybeSingle();
    if (saleError) throw new Error(saleError.message);
    if (!sale) throw Object.assign(new Error('Sale transaction not found'), { status: 404 });
    if (sale.is_deleted) throw Object.assign(new Error('Cannot add line items to an inactive sale'), { status: 400 });
    const { data: product, error: productError } = await supabase
      .from('product')
      .select('description, is_deleted')
      .eq('prodcode', trimmedProd)
      .maybeSingle();
    if (productError) throw new Error(productError.message);
    if (!product || product.is_deleted) {
      throw Object.assign(new Error(`Active product '${trimmedProd}' not found`), { status: 400 });
    }
    const { data: existing, error: duplicateError } = await supabase
      .from('salesdetail')
      .select('transno')
      .eq('transno', trimmedTrans)
      .eq('prodcode', trimmedProd)
      .maybeSingle();
    if (duplicateError) throw new Error(duplicateError.message);
    if (existing) {
      throw Object.assign(
        new Error(`Product '${trimmedProd}' already exists on transaction '${trimmedTrans}'`),
        { status: 409 }
      );
    }
    const unitPrice = await getSupabasePriceAsOf(supabase, trimmedProd, String(sale.salesdate));
    if (unitPrice === null) {
      throw Object.assign(new Error(`No active price found for product '${trimmedProd}' as of ${sale.salesdate}`), {
        status: 400,
      });
    }
    const stamp = formatJobStamp('CREATED', actor);
    const { data, error } = await supabase
      .from('salesdetail')
      .insert({ transno: trimmedTrans, prodcode: trimmedProd, quantity, is_deleted: false, stamp })
      .select('transno, prodcode, quantity, stamp')
      .single();
    if (error) throwSupabaseWriteError(error);
    return {
      transNo: data.transno,
      prodCode: data.prodcode,
      description: product.description,
      quantity: Number(data.quantity),
      unitPrice,
      lineTotal: Math.round(Number(data.quantity) * unitPrice * 100) / 100,
      status: 'Active',
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedTrans = transNo.trim();
  const trimmedProd = prodCode.trim();

  const saleRow = db.prepare('SELECT transNo, salesDate, status FROM SALES WHERE transNo = ?').get(trimmedTrans) as any;
  if (!saleRow) {
    const err = new Error('Sale transaction not found');
    (err as any).status = 404;
    throw err;
  }

  if (saleRow.status === 'Inactive') {
    const err = new Error('Cannot add line items to an inactive sale');
    (err as any).status = 400;
    throw err;
  }

  const prodRow = db.prepare('SELECT prodCode, description, status FROM PRODUCT WHERE prodCode = ?').get(trimmedProd) as any;
  if (!prodRow || prodRow.status !== 'Active') {
    const err = new Error(`Active product '${trimmedProd}' not found`);
    (err as any).status = 400;
    throw err;
  }

  const dup = db
    .prepare('SELECT 1 FROM SALESDETAIL WHERE transNo = ? AND prodCode = ?')
    .get(trimmedTrans, trimmedProd);
  if (dup) {
    const err = new Error(`Product '${trimmedProd}' already exists on transaction '${trimmedTrans}'`);
    (err as any).status = 409;
    throw err;
  }

  const priceRow = db
    .prepare(
      "SELECT unitPrice FROM PRICEHIST WHERE prodCode = ? AND status = 'Active' AND effDate <= ? ORDER BY effDate DESC LIMIT 1"
    )
    .get(trimmedProd, saleRow.salesDate) as any;
  if (!priceRow) {
    const err = new Error(`No active price found for product '${trimmedProd}' as of ${saleRow.salesDate}`);
    (err as any).status = 400;
    throw err;
  }
  const unitPrice = Number(priceRow.unitPrice || 0);
  const lineTotal = Math.round(quantity * unitPrice * 100) / 100;
  const stamp = formatJobStamp('CREATED', actor);

  db.prepare(
    `INSERT INTO SALESDETAIL (transNo, prodCode, quantity, status, stamp)
     VALUES (?, ?, ?, 'Active', ?)`
  ).run(trimmedTrans, trimmedProd, quantity, stamp);

  return {
    transNo: trimmedTrans,
    prodCode: trimmedProd,
    description: prodRow.description ?? null,
    quantity,
    unitPrice,
    lineTotal,
    status: 'Active',
    stamp,
  };
}

export async function updateSaleDetail({
  transNo,
  prodCode,
  quantity,
  actor = 'system',
}: {
  transNo: string;
  prodCode: string;
  quantity: number;
  actor?: string;
}) {
  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const trimmedTrans = transNo.trim();
    const trimmedProd = prodCode.trim();
    const { data: sale, error: saleError } = await supabase
      .from('sales')
      .select('salesdate, is_deleted')
      .eq('transno', trimmedTrans)
      .maybeSingle();
    if (saleError) throw new Error(saleError.message);
    if (!sale) throw Object.assign(new Error('Sale transaction not found'), { status: 404 });
    if (sale.is_deleted) throw Object.assign(new Error('Cannot edit line items of an inactive sale'), { status: 400 });
    const { data: existing, error: existingError } = await supabase
      .from('salesdetail')
      .select('is_deleted')
      .eq('transno', trimmedTrans)
      .eq('prodcode', trimmedProd)
      .maybeSingle();
    if (existingError) throw new Error(existingError.message);
    if (!existing) throw Object.assign(new Error('Sale line item not found'), { status: 404 });
    if (existing.is_deleted) throw Object.assign(new Error('Cannot edit an inactive sale line item'), { status: 400 });
    const stamp = formatJobStamp('EDITED', actor);
    const { data, error } = await supabase
      .from('salesdetail')
      .update({ quantity, stamp })
      .eq('transno', trimmedTrans)
      .eq('prodcode', trimmedProd)
      .select('transno, prodcode, quantity, stamp')
      .single();
    if (error) throwSupabaseWriteError(error);
    const unitPrice = (await getSupabasePriceAsOf(supabase, trimmedProd, String(sale.salesdate))) || 0;
    return {
      transNo: data.transno,
      prodCode: data.prodcode,
      quantity: Number(data.quantity),
      unitPrice,
      lineTotal: Math.round(Number(data.quantity) * unitPrice * 100) / 100,
      status: 'Active',
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedTrans = transNo.trim();
  const trimmedProd = prodCode.trim();

  const saleRow = db.prepare('SELECT transNo, salesDate, status FROM SALES WHERE transNo = ?').get(trimmedTrans) as any;
  if (!saleRow) {
    const err = new Error('Sale transaction not found');
    (err as any).status = 404;
    throw err;
  }
  if (saleRow.status === 'Inactive') {
    const err = new Error('Cannot edit line items of an inactive sale');
    (err as any).status = 400;
    throw err;
  }

  const existing = db
    .prepare('SELECT * FROM SALESDETAIL WHERE transNo = ? AND prodCode = ?')
    .get(trimmedTrans, trimmedProd) as any;
  if (!existing) {
    const err = new Error('Sale line item not found');
    (err as any).status = 404;
    throw err;
  }
  if (existing.status === 'Inactive') {
    const err = new Error('Cannot edit an inactive sale line item');
    (err as any).status = 400;
    throw err;
  }

  const priceRow = db
    .prepare(
      "SELECT unitPrice FROM PRICEHIST WHERE prodCode = ? AND status = 'Active' AND effDate <= ? ORDER BY effDate DESC LIMIT 1"
    )
    .get(trimmedProd, saleRow.salesDate) as any;
  const unitPrice = priceRow ? Number(priceRow.unitPrice || 0) : 0;
  const lineTotal = Math.round(quantity * unitPrice * 100) / 100;

  const stamp = formatJobStamp('EDITED', actor);
  db.prepare('UPDATE SALESDETAIL SET quantity = ?, stamp = ? WHERE transNo = ? AND prodCode = ?').run(
    quantity,
    stamp,
    trimmedTrans,
    trimmedProd
  );

  return {
    transNo: trimmedTrans,
    prodCode: trimmedProd,
    quantity,
    unitPrice,
    lineTotal,
    status: existing.status,
    stamp,
  };
}

export async function softDeleteSaleDetail({
  transNo,
  prodCode,
  actor = 'system',
}: {
  transNo: string;
  prodCode: string;
  actor?: string;
}) {
  if (isSupabaseConfigured()) {
    const data = await setSupabaseDeletedState(
      'salesdetail',
      { transno: transNo.trim(), prodcode: prodCode.trim() },
      true,
      actor
    );
    return {
      transNo: data.transno,
      prodCode: data.prodcode,
      status: 'Inactive',
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedTrans = transNo.trim();
  const trimmedProd = prodCode.trim();

  const saleRow = db.prepare('SELECT transNo, status FROM SALES WHERE transNo = ?').get(trimmedTrans) as any;
  if (!saleRow) {
    const err = new Error('Sale transaction not found');
    (err as any).status = 404;
    throw err;
  }
  if (saleRow.status === 'Inactive') {
    const err = new Error('Cannot delete line items of an inactive sale');
    (err as any).status = 400;
    throw err;
  }

  const existing = db
    .prepare('SELECT * FROM SALESDETAIL WHERE transNo = ? AND prodCode = ?')
    .get(trimmedTrans, trimmedProd) as any;
  if (!existing) {
    const err = new Error('Sale line item not found');
    (err as any).status = 404;
    throw err;
  }

  if (existing.status === 'Inactive') {
    const err = new Error('Sale line item is already inactive');
    (err as any).status = 400;
    throw err;
  }

  const stamp = formatJobStamp('DELETED', actor);
  db.prepare("UPDATE SALESDETAIL SET status = 'Inactive', stamp = ? WHERE transNo = ? AND prodCode = ?").run(
    stamp,
    trimmedTrans,
    trimmedProd
  );

  return {
    transNo: trimmedTrans,
    prodCode: trimmedProd,
    status: 'Inactive',
    stamp,
  };
}

export interface PaymentRecord {
  ORNo: string;
  payDate: string;
  amount: number;
  transNo: string;
  status?: string;
  stamp?: string;
}

function getSqliteSaleBalance(db: any, transNo: string, salesDate: string) {
  const totalRow = db
    .prepare(
      `SELECT ROUND(COALESCE((
         SELECT SUM(sd.quantity * COALESCE((
           SELECT ph.unitPrice
           FROM PRICEHIST ph
           WHERE ph.prodCode = sd.prodCode
             AND ph.status = 'Active'
             AND ph.effDate <= ?
           ORDER BY ph.effDate DESC
           LIMIT 1
         ), 0))
         FROM SALESDETAIL sd
         WHERE sd.transNo = ? AND sd.status = 'Active'
       ), 0), 2) AS totalAmount`
    )
    .get(salesDate, transNo) as any;

  const paidRow = db
    .prepare("SELECT ROUND(COALESCE(SUM(amount), 0), 2) AS totalPaid FROM PAYMENT WHERE transNo = ? AND status = 'Active'")
    .get(transNo) as any;

  const totalAmount = Number(totalRow?.totalAmount || 0);
  const totalPaid = Number(paidRow?.totalPaid || 0);
  const remainingBalance = Math.round((totalAmount - totalPaid) * 100) / 100;
  return { totalAmount, totalPaid, remainingBalance };
}

export async function getSalePayments({
  transNo,
  status,
  role = 'Admin',
}: {
  transNo: string;
  status?: string;
  role?: string;
}) {
  if (isSupabaseConfigured()) {
    const trimmedTrans = transNo.trim();
    if (!trimmedTrans) throw Object.assign(new Error('Transaction number is required'), { status: 400 });
    const supabase = requireSupabaseClient();
    const { data: sale, error: saleError } = await supabase
      .from('sales')
      .select('salesdate, is_deleted')
      .eq('transno', trimmedTrans)
      .maybeSingle();
    if (saleError) throw new Error(saleError.message);
    if (!sale || (role === 'User' && sale.is_deleted)) {
      throw Object.assign(new Error('Sale transaction not found'), { status: 404 });
    }
    let query = supabase
      .from('payment')
      .select('orno, paydate, amount, transno, is_deleted, stamp')
      .eq('transno', trimmedTrans)
      .order('paydate', { ascending: false });
    const normalizedPaymentStatus = String(status || '').toLowerCase();
    if (role === 'User' || !['inactive', 'all'].includes(normalizedPaymentStatus)) {
      query = query.eq('is_deleted', false);
    } else if (normalizedPaymentStatus === 'inactive') {
      query = query.eq('is_deleted', true);
    }
    const { data, error } = await query;
    if (error) throw new Error(`Payment query failed: ${error.message}`);
    const payments = (data || []).map((row: any) => {
      const base = {
        ORNo: row.orno,
        payDate: row.paydate,
        amount: Number(row.amount),
        transNo: row.transno,
      };
      return role === 'User' ? base : { ...base, status: mapStatus(row.is_deleted), stamp: row.stamp };
    });
    const balance = await getSupabaseSaleBalance(supabase, trimmedTrans, String(sale.salesdate));
    return { transNo: trimmedTrans, payments, total: payments.length, ...balance };
  }
  const db = getSqliteDb();
  const trimmedTrans = transNo.trim();
  if (!trimmedTrans) {
    const err = new Error('Transaction number is required');
    (err as any).status = 400;
    throw err;
  }

  const saleRow = db.prepare('SELECT transNo, salesDate, status FROM SALES WHERE transNo = ?').get(trimmedTrans) as any;
  if (!saleRow) {
    const err = new Error('Sale transaction not found');
    (err as any).status = 404;
    throw err;
  }

  const isStandardUser = role === 'User';
  if (isStandardUser && saleRow.status === 'Inactive') {
    const err = new Error('Sale transaction not found');
    (err as any).status = 404;
    throw err;
  }

  let query = 'SELECT ORNo, payDate, amount, transNo, status, stamp FROM PAYMENT WHERE transNo = ?';
  if (isStandardUser) {
    query += " AND status = 'Active'";
  } else {
    const normalizedStatus = String(status || '').trim().toLowerCase();
    if (normalizedStatus === 'inactive') {
      query += " AND status = 'Inactive'";
    } else if (normalizedStatus !== 'all') {
      query += " AND status = 'Active'";
    }
  }
  query += ' ORDER BY payDate DESC, ORNo DESC';

  const rows = db.prepare(query).all(trimmedTrans) as any[];
  const payments: PaymentRecord[] = rows.map((r) => {
    const base: PaymentRecord = {
      ORNo: r.ORNo,
      payDate: r.payDate,
      amount: Number(r.amount || 0),
      transNo: r.transNo,
    };
    if (isStandardUser) return base;
    return { ...base, status: r.status, stamp: r.stamp };
  });

  const balance = getSqliteSaleBalance(db, trimmedTrans, saleRow.salesDate);
  return {
    transNo: trimmedTrans,
    payments,
    total: payments.length,
    ...balance,
  };
}

export async function getAllPayments({ role = 'Admin' }: { role?: string } = {}) {
  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    const [{ data: paymentRows, error: paymentError }, { data: salesRows, error: salesError }] =
      await Promise.all([
        supabase
          .from('payment')
          .select('orno, paydate, amount, transno, is_deleted, stamp')
          .order('paydate', { ascending: false }),
        supabase.from('sales').select('transno, custno, is_deleted'),
      ]);
    if (paymentError) throw new Error(`Payment lookup failed: ${paymentError.message}`);
    if (salesError) throw new Error(`Sales lookup failed: ${salesError.message}`);
    const sales = new Map((salesRows || []).map((sale: any) => [sale.transno, sale]));
    const payments = (paymentRows || [])
      .filter((payment: any) => {
        const sale: any = sales.get(payment.transno);
        return role !== 'User' || (!payment.is_deleted && sale && !sale.is_deleted);
      })
      .map((payment: any) => {
        const sale: any = sales.get(payment.transno);
        return {
          ORNo: payment.orno,
          payDate: payment.paydate,
          amount: Number(payment.amount),
          transNo: payment.transno,
          custNo: sale?.custno ?? null,
          status: mapStatus(payment.is_deleted),
          stamp: payment.stamp,
        };
      });
    return { payments, total: payments.length };
  }

  const db = getSqliteDb();
  const rows = db.prepare(`
    SELECT p.ORNo, p.payDate, p.amount, p.transNo, p.status, p.stamp, s.custNo, s.status AS saleStatus
    FROM PAYMENT p
    LEFT JOIN SALES s ON s.transNo = p.transNo
    ORDER BY p.payDate DESC, p.ORNo DESC
  `).all() as any[];
  const payments = rows
    .filter((row) => role !== 'User' || (row.status === 'Active' && row.saleStatus === 'Active'))
    .map((row) => ({
      ORNo: row.ORNo,
      payDate: row.payDate,
      amount: Number(row.amount),
      transNo: row.transNo,
      custNo: row.custNo ?? null,
      status: row.status,
      stamp: row.stamp,
    }));
  return { payments, total: payments.length };
}

export async function recordPayment({
  ORNo,
  transNo,
  payDate,
  amount,
  actor = 'system',
}: {
  ORNo: string;
  transNo: string;
  payDate: string;
  amount: number;
  actor?: string;
}) {
  if (isSupabaseConfigured()) {
    const trimmedOR = ORNo.trim();
    const trimmedTrans = transNo.trim();
    const trimmedDate = payDate.trim();
    const roundedAmount = Math.round(amount * 100) / 100;
    if (!Number.isFinite(roundedAmount) || roundedAmount <= 0) {
      throw Object.assign(new Error('Payment amount must be a positive number (at least 0.01)'), { status: 400 });
    }
    const supabase = requireSupabaseClient();
    const { data: sale, error: saleError } = await supabase
      .from('sales')
      .select('salesdate, is_deleted')
      .eq('transno', trimmedTrans)
      .maybeSingle();
    if (saleError) throw new Error(saleError.message);
    if (!sale) throw Object.assign(new Error('Sale transaction not found'), { status: 404 });
    if (sale.is_deleted) throw Object.assign(new Error('Cannot record payment for an inactive sale'), { status: 400 });
    const balance = await getSupabaseSaleBalance(supabase, trimmedTrans, String(sale.salesdate));
    if (Math.round(roundedAmount * 100) > Math.round(balance.remainingBalance * 100)) {
      throw Object.assign(
        new Error(`Payment amount (${roundedAmount}) exceeds remaining balance (${balance.remainingBalance})`),
        { status: 400 }
      );
    }
    const stamp = formatJobStamp('CREATED', actor);
    const { data, error } = await supabase
      .from('payment')
      .insert({
        orno: trimmedOR,
        paydate: trimmedDate,
        amount: roundedAmount,
        transno: trimmedTrans,
        is_deleted: false,
        stamp,
      })
      .select('orno, paydate, amount, transno, is_deleted, stamp')
      .single();
    if (error) {
      if (error.code === '23505') {
        throw Object.assign(new Error(`Payment with ORNo '${trimmedOR}' already exists`), { status: 409 });
      }
      if (/overpayment|exceed|missing line prices|inactive/i.test(error.message)) {
        throw Object.assign(new Error(error.message), { status: 400 });
      }
      throw new Error(error.message);
    }
    return {
      ORNo: data.orno,
      payDate: data.paydate,
      amount: Number(data.amount),
      transNo: data.transno,
      status: mapStatus(data.is_deleted),
      stamp: data.stamp,
      totalAmount: balance.totalAmount,
      totalPaid: Math.round((balance.totalPaid + roundedAmount) * 100) / 100,
      remainingBalance: Math.round((balance.remainingBalance - roundedAmount) * 100) / 100,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedOR = ORNo.trim();
  const trimmedTrans = transNo.trim();
  const trimmedDate = payDate.trim();
  const roundedAmount = Math.round(amount * 100) / 100;

  if (!Number.isFinite(roundedAmount) || roundedAmount <= 0) {
    const err = new Error('Payment amount must be a positive number (at least 0.01)');
    (err as any).status = 400;
    throw err;
  }

  const saleRow = db.prepare('SELECT transNo, salesDate, status FROM SALES WHERE transNo = ?').get(trimmedTrans) as any;
  if (!saleRow) {
    const err = new Error('Sale transaction not found');
    (err as any).status = 404;
    throw err;
  }

  if (saleRow.status === 'Inactive') {
    const err = new Error('Cannot record payment for an inactive sale');
    (err as any).status = 400;
    throw err;
  }

  const dup = db.prepare('SELECT 1 FROM PAYMENT WHERE ORNo = ?').get(trimmedOR);
  if (dup) {
    const err = new Error(`Payment with ORNo '${trimmedOR}' already exists`);
    (err as any).status = 409;
    throw err;
  }

  const { totalAmount, totalPaid, remainingBalance } = getSqliteSaleBalance(db, trimmedTrans, saleRow.salesDate);

  if (Math.round(roundedAmount * 100) > Math.round(remainingBalance * 100)) {
    const err = new Error(`Payment amount (${roundedAmount}) exceeds remaining balance (${remainingBalance})`);
    (err as any).status = 400;
    throw err;
  }

  const stamp = formatJobStamp('CREATED', actor);

  db.prepare(
    `INSERT INTO PAYMENT (ORNo, payDate, amount, transNo, status, stamp)
     VALUES (?, ?, ?, ?, 'Active', ?)`
  ).run(trimmedOR, trimmedDate, roundedAmount, trimmedTrans, stamp);

  try {
    db.prepare(
      `INSERT INTO audit_log (performedBy, action, tableName, recordId, details)
       VALUES (?, 'CREATED', 'PAYMENT', ?, ?)`
    ).run(
      actor,
      trimmedOR,
      JSON.stringify({ ORNo: trimmedOR, transNo: trimmedTrans, payDate: trimmedDate, amount: roundedAmount, status: 'Active' })
    );
  } catch {
    // Non-fatal if audit_log schema differs
  }

  return {
    ORNo: trimmedOR,
    payDate: trimmedDate,
    amount: roundedAmount,
    transNo: trimmedTrans,
    status: 'Active',
    stamp,
    totalAmount,
    totalPaid: Math.round((totalPaid + roundedAmount) * 100) / 100,
    remainingBalance: Math.round((remainingBalance - roundedAmount) * 100) / 100,
  };
}

export async function getProductMasterReport() {
  if (isSupabaseConfigured()) {
    const supabase = getAdminClient();
    const today = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const [{ data: products, error: prodErr }, { data: prices, error: priceErr }] = await Promise.all([
      supabase
        .from('product')
        .select('prodcode, description, unit')
        .eq('is_deleted', false)
        .order('prodcode', { ascending: true }),
      supabase
        .from('pricehist')
        .select('prodcode, unitprice, effdate')
        .eq('is_deleted', false)
        .lte('effdate', today)
        .order('effdate', { ascending: false }),
    ]);
    if (prodErr) throw new Error(prodErr.message);
    if (priceErr) throw new Error(priceErr.message);

    const latestPriceByProd = new Map<string, number>();
    for (const p of prices || []) {
      if (!latestPriceByProd.has(p.prodcode)) {
        latestPriceByProd.set(p.prodcode, Number(p.unitprice));
      }
    }

    const items = (products || []).map((r: any) => ({
      prodCode: r.prodcode,
      description: r.description ?? null,
      unit: r.unit ?? null,
      currentPrice: latestPriceByProd.has(r.prodcode) ? latestPriceByProd.get(r.prodcode)! : null,
    }));

    return {
      reportTitle: 'Product Master List',
      generatedAt: new Date().toISOString(),
      rows: items,
      total: items.length,
    };
  }

  const db = getSqliteDb();
  const rows = db
    .prepare(
      `SELECT p.prodCode, p.description, p.unit,
              (
                SELECT ph.unitPrice
                FROM PRICEHIST ph
                WHERE ph.prodCode = p.prodCode
                  AND ph.status = 'Active'
                  AND ph.effDate <= date('now', '+8 hours')
                ORDER BY ph.effDate DESC
                LIMIT 1
              ) AS currentPrice
       FROM PRODUCT p
       WHERE p.status = 'Active'
       ORDER BY p.prodCode ASC`
    )
    .all() as any[];

  const items = rows.map((r) => ({
    prodCode: r.prodCode,
    description: r.description ?? null,
    unit: r.unit ?? null,
    currentPrice: r.currentPrice !== null && r.currentPrice !== undefined ? Number(r.currentPrice) : null,
  }));

  return {
    reportTitle: 'Product Master List',
    generatedAt: new Date().toISOString(),
    rows: items,
    total: items.length,
  };
}

export async function getActiveEmployeesReport() {
  if (isSupabaseConfigured()) {
    const supabase = getAdminClient();
    const { data, error } = await supabase
      .from('employee')
      .select('empno, lastname, firstname, hiredate')
      .eq('is_deleted', false)
      .is('sepdate', null)
      .order('lastname', { ascending: true })
      .order('firstname', { ascending: true })
      .order('empno', { ascending: true });
    if (error) throw new Error(error.message);

    const rows = (data || []).map((r: any) => ({
      empNo: r.empno,
      lastName: r.lastname,
      firstName: r.firstname,
      hireDate: r.hiredate,
      status: 'Active',
    }));

    return {
      reportTitle: 'Active Employees Report',
      generatedAt: new Date().toISOString(),
      rows,
      total: rows.length,
    };
  }

  const db = getSqliteDb();
  const rows = db
    .prepare(
      `SELECT empNo, lastName, firstName, hireDate
       FROM EMPLOYEE
       WHERE status = 'Active'
         AND (sepDate IS NULL OR TRIM(sepDate) = '')
       ORDER BY lastName ASC, firstName ASC, empNo ASC`
    )
    .all() as any[];

  return {
    reportTitle: 'Active Employees Report',
    generatedAt: new Date().toISOString(),
    rows,
    total: rows.length,
  };
}

export async function getAllEmployeesReport() {
  if (isSupabaseConfigured()) {
    const supabase = getAdminClient();
    const { data, error } = await supabase
      .from('employee')
      .select('empno, lastname, firstname, hiredate, sepdate, is_deleted')
      .order('lastname', { ascending: true })
      .order('firstname', { ascending: true })
      .order('empno', { ascending: true });
    if (error) throw new Error(error.message);

    const rows = (data || []).map((r: any) => ({
      empNo: r.empno,
      lastName: r.lastname,
      firstName: r.firstname,
      hireDate: r.hiredate,
      sepDate: r.sepdate,
      status: r.is_deleted || r.sepdate ? 'Inactive' : 'Active',
    }));
    return {
      reportTitle: 'All Employees Report',
      generatedAt: new Date().toISOString(),
      rows,
      total: rows.length,
    };
  }

  const db = getSqliteDb();
  const rows = db
    .prepare(
      `SELECT empNo, lastName, firstName, hireDate, sepDate, status
       FROM EMPLOYEE
       ORDER BY lastName ASC, firstName ASC, empNo ASC`
    )
    .all() as any[];

  return {
    reportTitle: 'All Employees Report',
    generatedAt: new Date().toISOString(),
    rows,
    total: rows.length,
  };
}

export async function getEmployeeJobHistoryReport(empNo: string) {
  const trimmedNo = typeof empNo === 'string' ? empNo.trim() : '';
  if (!trimmedNo) {
    const err = new Error('Employee number is required');
    (err as any).status = 400;
    throw err;
  }

  if (isSupabaseConfigured()) {
    const supabase = getAdminClient();
    const { data: emp, error: empErr } = await supabase
      .from('employee')
      .select('empno, lastname, firstname, hiredate, sepdate, is_deleted')
      .eq('empno', trimmedNo)
      .maybeSingle();
    if (empErr) throw new Error(empErr.message);
    if (!emp) {
      const err = new Error('Employee not found');
      (err as any).status = 404;
      throw err;
    }

    const [{ data: jhRows, error: jhErr }, { data: jobs, error: jobErr }, { data: depts, error: deptErr }] =
      await Promise.all([
        supabase
          .from('jobhistory')
          .select('effdate, jobcode, deptcode, salary, is_deleted')
          .eq('empno', trimmedNo)
          .order('effdate', { ascending: true }),
        supabase.from('job').select('jobcode, jobdesc'),
        supabase.from('department').select('deptcode, deptname'),
      ]);
    if (jhErr) throw new Error(jhErr.message);
    if (jobErr) throw new Error(jobErr.message);
    if (deptErr) throw new Error(deptErr.message);

    const jobMap = new Map<string, string>((jobs || []).map((j: any) => [j.jobcode, j.jobdesc]));
    const deptMap = new Map<string, string>((depts || []).map((d: any) => [d.deptcode, d.deptname]));

    const history = (jhRows || []).map((r: any) => ({
      effDate: r.effdate,
      jobCode: r.jobcode,
      jobDesc: jobMap.get(r.jobcode) ?? null,
      deptCode: r.deptcode ?? null,
      deptName: r.deptcode ? deptMap.get(r.deptcode) ?? null : null,
      salary: r.salary !== null && r.salary !== undefined ? Number(r.salary) : null,
      status: r.is_deleted ? 'Inactive' : 'Active',
    }));

    return {
      reportTitle: 'Employee Job History Report',
      generatedAt: new Date().toISOString(),
      employee: {
        empNo: emp.empno,
        lastName: emp.lastname,
        firstName: emp.firstname,
        hireDate: emp.hiredate,
        sepDate: emp.sepdate,
        status: emp.is_deleted || emp.sepdate ? 'Inactive' : 'Active',
      },
      rows: history,
      total: history.length,
    };
  }

  const db = getSqliteDb();
  const emp = db
    .prepare('SELECT empNo, lastName, firstName, hireDate, sepDate, status FROM EMPLOYEE WHERE empNo = ?')
    .get(trimmedNo) as any;

  if (!emp) {
    const err = new Error('Employee not found');
    (err as any).status = 404;
    throw err;
  }

  const rows = db
    .prepare(
      `SELECT jh.effDate, jh.jobCode, j.jobDesc, jh.deptCode, d.deptName, jh.salary, jh.status
       FROM JOBHISTORY jh
       LEFT JOIN JOB j ON j.jobCode = jh.jobCode
       LEFT JOIN DEPARTMENT d ON d.deptCode = jh.deptCode
       WHERE jh.empNo = ? AND jh.status = 'Active'
       ORDER BY jh.effDate DESC`
    )
    .all(trimmedNo) as any[];

  const history = rows.map((r) => ({
    effDate: r.effDate,
    jobCode: r.jobCode,
    jobDesc: r.jobDesc ?? null,
    deptCode: r.deptCode ?? null,
    deptName: r.deptName ?? null,
    salary: r.salary !== null && r.salary !== undefined ? Number(r.salary) : null,
    status: r.status,
  }));

  return {
    reportTitle: 'Employee Job History Report',
    generatedAt: new Date().toISOString(),
    employee: emp,
    rows: history,
    total: history.length,
  };
}

function parseSqliteAnalyticsParams({
  fromDate,
  toDate,
  topN,
}: {
  fromDate?: string;
  toDate?: string;
  topN?: string | number;
}) {
  if (fromDate !== undefined && fromDate !== null && typeof fromDate !== 'string') {
    const err = new Error('fromDate must be a string (YYYY-MM-DD)');
    (err as any).status = 400;
    throw err;
  }
  if (toDate !== undefined && toDate !== null && typeof toDate !== 'string') {
    const err = new Error('toDate must be a string (YYYY-MM-DD)');
    (err as any).status = 400;
    throw err;
  }

  const from = typeof fromDate === 'string' && fromDate.trim() ? fromDate.trim() : null;
  const to = typeof toDate === 'string' && toDate.trim() ? toDate.trim() : null;

  const isDate = (v: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || v.startsWith('0000-')) return false;
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
  };

  if (from && !isDate(from)) {
    const err = new Error('Invalid fromDate (expected YYYY-MM-DD)');
    (err as any).status = 400;
    throw err;
  }
  if (to && !isDate(to)) {
    const err = new Error('Invalid toDate (expected YYYY-MM-DD)');
    (err as any).status = 400;
    throw err;
  }
  if (from && to && from > to) {
    const err = new Error('fromDate must be less than or equal to toDate');
    (err as any).status = 400;
    throw err;
  }

  let limit = 10;
  if (topN !== undefined && topN !== null && String(topN).trim() !== '') {
    if (typeof topN === 'boolean' || Array.isArray(topN) || !/^\d+$/.test(String(topN).trim())) {
      const err = new Error('topN must be an integer between 1 and 100');
      (err as any).status = 400;
      throw err;
    }
    const parsed = Number(String(topN).trim());
    if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 100) {
      const err = new Error('topN must be an integer between 1 and 100');
      (err as any).status = 400;
      throw err;
    }
    limit = parsed;
  }

  return { fromDate: from, toDate: to, topN: limit };
}

function getSqliteUnfilteredGrandTotal(db: any, fromDate: string | null, toDate: string | null) {
  const clauses = ["s.status = 'Active'", "sd.status = 'Active'"];
  const params: any[] = [];
  if (fromDate) {
    clauses.push('s.salesDate >= ?');
    params.push(fromDate);
  }
  if (toDate) {
    clauses.push("s.salesDate < date(?, '+1 day')");
    params.push(toDate);
  }
  const row = db
    .prepare(
      `SELECT ROUND(COALESCE(SUM(sd.quantity * COALESCE((
         SELECT ph.unitPrice FROM PRICEHIST ph
         WHERE ph.prodCode = sd.prodCode AND ph.status = 'Active' AND ph.effDate <= s.salesDate
         ORDER BY ph.effDate DESC LIMIT 1
       ), 0)), 0), 2) AS grandTotalSales
       FROM SALES s
       JOIN SALESDETAIL sd ON sd.transNo = s.transNo
       WHERE ${clauses.join(' AND ')}`
    )
    .get(...params) as any;
  return Number(row?.grandTotalSales || 0);
}

async function getSupabaseSalesAnalyticsData(filters: { fromDate: string | null; toDate: string | null }) {
  const supabase = getAdminClient();
  let salesQuery = supabase
    .from('sales')
    .select('transno, salesdate, custno')
    .eq('is_deleted', false);
  if (filters.fromDate) salesQuery = salesQuery.gte('salesdate', filters.fromDate);
  if (filters.toDate) salesQuery = salesQuery.lte('salesdate', filters.toDate);

  const [{ data: salesRows, error: salesErr }, { data: detailRows, error: detErr }, { data: priceRows, error: priceErr }] =
    await Promise.all([
      salesQuery,
      supabase.from('salesdetail').select('transno, prodcode, quantity').eq('is_deleted', false),
      supabase
        .from('pricehist')
        .select('prodcode, unitprice, effdate')
        .eq('is_deleted', false)
        .order('effdate', { ascending: false }),
    ]);
  if (salesErr) throw new Error(salesErr.message);
  if (detErr) throw new Error(detErr.message);
  if (priceErr) throw new Error(priceErr.message);

  const pricesByProd = new Map<string, Array<{ effDate: string; unitPrice: number }>>();
  for (const p of priceRows || []) {
    const list = pricesByProd.get(p.prodcode) || [];
    list.push({ effDate: String(p.effdate), unitPrice: Number(p.unitprice || 0) });
    pricesByProd.set(p.prodcode, list);
  }

  const getUnitPriceAsOf = (prodCode: string, salesDate: string): number => {
    const list = pricesByProd.get(prodCode);
    if (!list) return 0;
    for (const p of list) {
      if (p.effDate <= salesDate) return p.unitPrice;
    }
    return 0;
  };

  const salesMap = new Map<string, { transNo: string; salesDate: string; custNo: string | null }>();
  for (const s of salesRows || []) {
    salesMap.set(s.transno, {
      transNo: s.transno,
      salesDate: String(s.salesdate),
      custNo: s.custno ?? null,
    });
  }

  let grandTotalSales = 0;
  const enrichedLines: Array<{ transNo: string; salesDate: string; custNo: string | null; prodCode: string; quantity: number; lineTotal: number }> = [];
  for (const d of detailRows || []) {
    const sale = salesMap.get(d.transno);
    if (!sale) continue;
    const qty = Number(d.quantity || 0);
    const lineTotal = qty * getUnitPriceAsOf(d.prodcode, sale.salesDate);
    grandTotalSales += lineTotal;
    enrichedLines.push({
      transNo: d.transno,
      salesDate: sale.salesDate,
      custNo: sale.custNo,
      prodCode: d.prodcode,
      quantity: qty,
      lineTotal,
    });
  }

  return {
    supabase,
    salesRows: salesRows || [],
    enrichedLines,
    grandTotalSales: Math.round(grandTotalSales * 100) / 100,
  };
}

export async function getTopCustomersReport({
  fromDate,
  toDate,
  topN,
}: {
  fromDate?: string;
  toDate?: string;
  topN?: string | number;
} = {}) {
  const filters = parseSqliteAnalyticsParams({ fromDate, toDate, topN });
  if (isSupabaseConfigured()) {
    const { supabase, enrichedLines, grandTotalSales } = await getSupabaseSalesAnalyticsData(filters);
    const { data: customers, error: custErr } = await supabase.from('customer').select('custno, custname');
    if (custErr) throw new Error(custErr.message);
    const custMap = new Map<string, string>((customers || []).map((c: any) => [c.custno, c.custname]));

    const agg = new Map<string, { custNo: string; custName: string; txSet: Set<string>; totalSales: number }>();
    for (const line of enrichedLines) {
      const custNo = line.custNo ?? 'Unassigned';
      const custName = line.custNo ? custMap.get(line.custNo) ?? 'Unassigned' : 'Unassigned';
      const entry = agg.get(custNo) || { custNo, custName, txSet: new Set<string>(), totalSales: 0 };
      entry.txSet.add(line.transNo);
      entry.totalSales += line.lineTotal;
      agg.set(custNo, entry);
    }

    const items = Array.from(agg.values())
      .map((e) => ({
        custNo: e.custNo,
        custName: e.custName,
        transactionCount: e.txSet.size,
        totalSales: Math.round(e.totalSales * 100) / 100,
      }))
      .sort((a, b) => b.totalSales - a.totalSales || a.custNo.localeCompare(b.custNo))
      .slice(0, filters.topN);

    return {
      reportTitle: 'Top Customers Report',
      generatedAt: new Date().toISOString(),
      filters,
      rows: items,
      total: items.length,
      grandTotalSales,
    };
  }

  const db = getSqliteDb();
  const clauses = ["s.status = 'Active'", "sd.status = 'Active'"];
  const params: any[] = [];
  if (filters.fromDate) {
    clauses.push('s.salesDate >= ?');
    params.push(filters.fromDate);
  }
  if (filters.toDate) {
    clauses.push("s.salesDate < date(?, '+1 day')");
    params.push(filters.toDate);
  }
  params.push(filters.topN);

  const rows = db
    .prepare(
      `SELECT COALESCE(s.custNo, 'Unassigned') AS custNo,
              COALESCE(c.custName, 'Unassigned') AS custName,
              COUNT(DISTINCT s.transNo) AS transactionCount,
              ROUND(COALESCE(SUM(sd.quantity * COALESCE((
                SELECT ph.unitPrice FROM PRICEHIST ph
                WHERE ph.prodCode = sd.prodCode AND ph.status = 'Active' AND ph.effDate <= s.salesDate
                ORDER BY ph.effDate DESC LIMIT 1
              ), 0)), 0), 2) AS totalSales
       FROM SALES s
       LEFT JOIN CUSTOMER c ON c.custNo = s.custNo
       JOIN SALESDETAIL sd ON sd.transNo = s.transNo
       WHERE ${clauses.join(' AND ')}
       GROUP BY COALESCE(s.custNo, 'Unassigned'), COALESCE(c.custName, 'Unassigned')
       ORDER BY totalSales DESC, custNo ASC
       LIMIT ?`
    )
    .all(...params) as any[];

  const items = rows.map((r) => ({
    custNo: r.custNo,
    custName: r.custName ?? null,
    transactionCount: Number(r.transactionCount || 0),
    totalSales: Number(r.totalSales || 0),
  }));

  const grandTotalSales = getSqliteUnfilteredGrandTotal(db, filters.fromDate, filters.toDate);

  return {
    reportTitle: 'Top Customers Report',
    generatedAt: new Date().toISOString(),
    filters,
    rows: items,
    total: items.length,
    grandTotalSales,
  };
}

export async function getTopProductsReport({
  fromDate,
  toDate,
  topN,
}: {
  fromDate?: string;
  toDate?: string;
  topN?: string | number;
} = {}) {
  const filters = parseSqliteAnalyticsParams({ fromDate, toDate, topN });
  if (isSupabaseConfigured()) {
    const { supabase, enrichedLines, grandTotalSales } = await getSupabaseSalesAnalyticsData(filters);
    const { data: products, error: prodErr } = await supabase
      .from('product')
      .select('prodcode, description, unit');
    if (prodErr) throw new Error(prodErr.message);
    const prodMap = new Map<string, { description: string | null; unit: string | null }>(
      (products || []).map((p: any) => [p.prodcode, { description: p.description ?? null, unit: p.unit ?? null }])
    );

    const agg = new Map<string, { prodCode: string; description: string | null; unit: string | null; totalQty: number; totalRevenue: number }>();
    for (const line of enrichedLines) {
      const meta = prodMap.get(line.prodCode) || { description: null, unit: null };
      const entry = agg.get(line.prodCode) || {
        prodCode: line.prodCode,
        description: meta.description,
        unit: meta.unit,
        totalQty: 0,
        totalRevenue: 0,
      };
      entry.totalQty += line.quantity;
      entry.totalRevenue += line.lineTotal;
      agg.set(line.prodCode, entry);
    }

    const items = Array.from(agg.values())
      .map((e) => ({
        prodCode: e.prodCode,
        description: e.description,
        unit: e.unit,
        totalQuantity: e.totalQty,
        totalRevenue: Math.round(e.totalRevenue * 100) / 100,
      }))
      .sort((a, b) => b.totalRevenue - a.totalRevenue || a.prodCode.localeCompare(b.prodCode))
      .slice(0, filters.topN);

    return {
      reportTitle: 'Top Products Report',
      generatedAt: new Date().toISOString(),
      filters,
      rows: items,
      total: items.length,
      grandTotalSales,
    };
  }

  const db = getSqliteDb();
  const clauses = ["s.status = 'Active'", "sd.status = 'Active'"];
  const params: any[] = [];
  if (filters.fromDate) {
    clauses.push('s.salesDate >= ?');
    params.push(filters.fromDate);
  }
  if (filters.toDate) {
    clauses.push("s.salesDate < date(?, '+1 day')");
    params.push(filters.toDate);
  }
  params.push(filters.topN);

  const rows = db
    .prepare(
      `SELECT p.prodCode, p.description, p.unit,
              COALESCE(SUM(sd.quantity), 0) AS totalQuantity,
              ROUND(COALESCE(SUM(sd.quantity * COALESCE((
                SELECT ph.unitPrice FROM PRICEHIST ph
                WHERE ph.prodCode = sd.prodCode AND ph.status = 'Active' AND ph.effDate <= s.salesDate
                ORDER BY ph.effDate DESC LIMIT 1
              ), 0)), 0), 2) AS totalSales
       FROM SALES s
       JOIN SALESDETAIL sd ON sd.transNo = s.transNo
       JOIN PRODUCT p ON p.prodCode = sd.prodCode
       WHERE ${clauses.join(' AND ')}
       GROUP BY p.prodCode, p.description, p.unit
       ORDER BY totalSales DESC, p.prodCode ASC
       LIMIT ?`
    )
    .all(...params) as any[];

  const items = rows.map((r) => ({
    prodCode: r.prodCode,
    description: r.description ?? null,
    unit: r.unit ?? null,
    totalQuantity: Number(r.totalQuantity || 0),
    totalSales: Number(r.totalSales || 0),
  }));

  const grandTotalSales = getSqliteUnfilteredGrandTotal(db, filters.fromDate, filters.toDate);

  return {
    reportTitle: 'Top Products Report',
    generatedAt: new Date().toISOString(),
    filters,
    rows: items,
    total: items.length,
    grandTotalSales,
  };
}

export async function getTopSalesReport({
  fromDate,
  toDate,
  topN,
}: {
  fromDate?: string;
  toDate?: string;
  topN?: string | number;
} = {}) {
  const filters = parseSqliteAnalyticsParams({ fromDate, toDate, topN });
  if (isSupabaseConfigured()) {
    const { supabase, enrichedLines, grandTotalSales } = await getSupabaseSalesAnalyticsData(filters);
    const { data: customers, error: custErr } = await supabase.from('customer').select('custno, custname');
    if (custErr) throw new Error(custErr.message);
    const custMap = new Map<string, string>((customers || []).map((c: any) => [c.custno, c.custname]));

    const agg = new Map<string, { transNo: string; salesDate: string; custNo: string | null; custName: string | null; totalAmount: number }>();
    for (const line of enrichedLines) {
      const entry = agg.get(line.transNo) || {
        transNo: line.transNo,
        salesDate: line.salesDate,
        custNo: line.custNo,
        custName: line.custNo ? custMap.get(line.custNo) ?? null : null,
        totalAmount: 0,
      };
      entry.totalAmount += line.lineTotal;
      agg.set(line.transNo, entry);
    }

    const items = Array.from(agg.values())
      .map((e) => ({
        transNo: e.transNo,
        salesDate: e.salesDate,
        custNo: e.custNo,
        custName: e.custName,
        totalAmount: Math.round(e.totalAmount * 100) / 100,
      }))
      .sort((a, b) => b.totalAmount - a.totalAmount || a.transNo.localeCompare(b.transNo))
      .slice(0, filters.topN);

    return {
      reportTitle: 'Top Sales Report',
      generatedAt: new Date().toISOString(),
      filters,
      rows: items,
      total: items.length,
      grandTotalSales,
    };
  }

  const db = getSqliteDb();
  const clauses = ["s.status = 'Active'", "sd.status = 'Active'"];
  const params: any[] = [];
  if (filters.fromDate) {
    clauses.push('s.salesDate >= ?');
    params.push(filters.fromDate);
  }
  if (filters.toDate) {
    clauses.push("s.salesDate < date(?, '+1 day')");
    params.push(filters.toDate);
  }
  params.push(filters.topN);

  const rows = db
    .prepare(
      `SELECT s.transNo, s.salesDate, s.custNo, c.custName,
              ROUND(COALESCE(SUM(sd.quantity * COALESCE((
                SELECT ph.unitPrice FROM PRICEHIST ph
                WHERE ph.prodCode = sd.prodCode AND ph.status = 'Active' AND ph.effDate <= s.salesDate
                ORDER BY ph.effDate DESC LIMIT 1
              ), 0)), 0), 2) AS totalAmount
       FROM SALES s
       LEFT JOIN CUSTOMER c ON c.custNo = s.custNo
       JOIN SALESDETAIL sd ON sd.transNo = s.transNo
       WHERE ${clauses.join(' AND ')}
       GROUP BY s.transNo, s.salesDate, s.custNo, c.custName
       ORDER BY totalAmount DESC, s.transNo ASC
       LIMIT ?`
    )
    .all(...params) as any[];

  const items = rows.map((r) => ({
    transNo: r.transNo,
    salesDate: r.salesDate,
    custNo: r.custNo,
    custName: r.custName ?? null,
    totalAmount: Number(r.totalAmount || 0),
  }));

  const grandTotalSales = getSqliteUnfilteredGrandTotal(db, filters.fromDate, filters.toDate);

  return {
    reportTitle: 'Top Sales Report',
    generatedAt: new Date().toISOString(),
    filters,
    rows: items,
    total: items.length,
    grandTotalSales,
  };
}

export async function getTransactionBalance(transNo: string, role = 'Admin') {
  if (isSupabaseConfigured()) {
    const trimmedTrans = typeof transNo === 'string' ? transNo.trim() : '';
    if (!trimmedTrans) throw Object.assign(new Error('Transaction number is required'), { status: 400 });
    const supabase = requireSupabaseClient();
    const { data: sale, error } = await supabase
      .from('sales')
      .select('transno, salesdate, is_deleted')
      .eq('transno', trimmedTrans)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!sale || (role === 'User' && sale.is_deleted)) {
      throw Object.assign(new Error('Sale transaction not found'), { status: 404 });
    }
    const balance = await getSupabaseSaleBalance(supabase, trimmedTrans, String(sale.salesdate));
    return {
      transNo: trimmedTrans,
      salesDate: sale.salesdate,
      totalAmount: balance.totalAmount,
      paidAmount: balance.totalPaid,
      balance: balance.remainingBalance,
    };
  }
  const db = getSqliteDb();
  const trimmedTrans = typeof transNo === 'string' ? transNo.trim() : '';
  if (!trimmedTrans) {
    const err = new Error('Transaction number is required');
    (err as any).status = 400;
    throw err;
  }

  const saleRow = db.prepare('SELECT transNo, salesDate, status FROM SALES WHERE transNo = ?').get(trimmedTrans) as any;
  if (!saleRow) {
    const err = new Error('Sale transaction not found');
    (err as any).status = 404;
    throw err;
  }

  if (role === 'User' && saleRow.status === 'Inactive') {
    const err = new Error('Sale transaction not found');
    (err as any).status = 404;
    throw err;
  }

  const { totalAmount, totalPaid, remainingBalance } = getSqliteSaleBalance(
    db,
    trimmedTrans,
    saleRow.salesDate
  );

  return {
    transNo: trimmedTrans,
    salesDate: saleRow.salesDate,
    totalAmount,
    paidAmount: totalPaid,
    balance: remainingBalance,
  };
}

export async function getCustomerBalance(custNo: string, role = 'Admin') {
  if (isSupabaseConfigured()) {
    const trimmedCust = typeof custNo === 'string' ? custNo.trim() : '';
    if (!trimmedCust) throw Object.assign(new Error('Customer number is required'), { status: 400 });
    const supabase = requireSupabaseClient();
    const { data: customer, error: customerError } = await supabase
      .from('customer')
      .select('custno, custname, is_deleted')
      .eq('custno', trimmedCust)
      .maybeSingle();
    if (customerError) throw new Error(customerError.message);
    if (!customer || (role === 'User' && customer.is_deleted)) {
      throw Object.assign(new Error('Customer not found'), { status: 404 });
    }
    const { data: sales, error: salesError } = await supabase
      .from('sales')
      .select('transno, salesdate')
      .eq('custno', trimmedCust)
      .eq('is_deleted', false);
    if (salesError) throw new Error(salesError.message);
    const balances = await Promise.all((sales || []).map((sale: any) =>
      getSupabaseSaleBalance(supabase, sale.transno, String(sale.salesdate))
    ));
    const totalAmount = balances.reduce((sum, balance) => sum + balance.totalAmount, 0);
    const paidAmount = balances.reduce((sum, balance) => sum + balance.totalPaid, 0);
    return {
      custNo: trimmedCust,
      custName: customer.custname,
      totalAmount: Math.round(totalAmount * 100) / 100,
      paidAmount: Math.round(paidAmount * 100) / 100,
      balance: Math.round((totalAmount - paidAmount) * 100) / 100,
    };
  }
  const db = getSqliteDb();
  const trimmedCust = typeof custNo === 'string' ? custNo.trim() : '';
  if (!trimmedCust) {
    const err = new Error('Customer number is required');
    (err as any).status = 400;
    throw err;
  }

  const custRow = db.prepare('SELECT custNo, custName, status FROM CUSTOMER WHERE custNo = ?').get(trimmedCust) as any;
  if (!custRow) {
    const err = new Error('Customer not found');
    (err as any).status = 404;
    throw err;
  }

  if (role === 'User' && custRow.status === 'Inactive') {
    const err = new Error('Customer not found');
    (err as any).status = 404;
    throw err;
  }

  const totalRow = db
    .prepare(
      `SELECT ROUND(COALESCE(SUM(sd.quantity * COALESCE((
         SELECT ph.unitPrice FROM PRICEHIST ph
         WHERE ph.prodCode = sd.prodCode AND ph.status = 'Active' AND ph.effDate <= s.salesDate
         ORDER BY ph.effDate DESC LIMIT 1
       ), 0)), 0), 2) AS totalAmount
       FROM SALES s
       JOIN SALESDETAIL sd ON sd.transNo = s.transNo
       WHERE s.custNo = ? AND s.status = 'Active' AND sd.status = 'Active'`
    )
    .get(trimmedCust) as any;

  const paidRow = db
    .prepare(
      `SELECT ROUND(COALESCE(SUM(p.amount), 0), 2) AS paidAmount
       FROM PAYMENT p
       JOIN SALES s ON s.transNo = p.transNo
       WHERE s.custNo = ? AND s.status = 'Active' AND p.status = 'Active'`
    )
    .get(trimmedCust) as any;

  const totalAmount = Number(totalRow?.totalAmount || 0);
  const paidAmount = Number(paidRow?.paidAmount || 0);
  const balance = Math.round((totalAmount - paidAmount) * 100) / 100;

  return {
    custNo: trimmedCust,
    custName: custRow.custName ?? null,
    totalAmount,
    paidAmount,
    balance,
  };
}

export async function softDeleteSale({
  transNo,
  actor = 'system',
}: {
  transNo: string;
  actor?: string;
}) {
  if (isSupabaseConfigured()) {
    const trans = typeof transNo === 'string' ? transNo.trim() : '';
    if (!trans) throw Object.assign(new Error('Transaction number is required'), { status: 400 });
    const { data, error } = await requireSupabaseClient().rpc('soft_delete_sale', {
      p_transno: trans,
      p_stamp: formatJobStamp('DELETED', actor),
    });
    if (error) throwSupabaseWriteError(error);
    if (!data) throw Object.assign(new Error('Sale transaction not found'), { status: 404 });
    return {
      transNo: trans,
      status: 'Inactive',
      stamp: data.stamp,
    };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedTrans = typeof transNo === 'string' ? transNo.trim() : '';
  if (!trimmedTrans) {
    const err = new Error('Transaction number is required');
    (err as any).status = 400;
    throw err;
  }

  const existing = db.prepare('SELECT * FROM SALES WHERE transNo = ?').get(trimmedTrans) as any;
  if (!existing) {
    const err = new Error('Sale transaction not found');
    (err as any).status = 404;
    throw err;
  }

  if (existing.status === 'Inactive') {
    const err = new Error('Sale transaction is already inactive');
    (err as any).status = 400;
    throw err;
  }

  const stamp = formatJobStamp('DELETED', actor);
  db.exec('BEGIN TRANSACTION;');
  try {
    db.prepare("UPDATE PAYMENT SET status = 'Inactive', stamp = ? WHERE transNo = ? AND status = 'Active'")
      .run(stamp, trimmedTrans);
    db.prepare("UPDATE SALES SET status = 'Inactive', stamp = ? WHERE transNo = ?")
      .run(stamp, trimmedTrans);
    db.exec('COMMIT;');
  } catch (error) {
    db.exec('ROLLBACK;');
    throw error;
  }

  return {
    transNo: trimmedTrans,
    status: 'Inactive',
    total: 0,
    totalAmount: 0,
    stamp,
  };
}

export async function restoreSale({
  transNo,
  actor = 'system',
}: {
  transNo: string;
  actor?: string;
}) {
  if (isSupabaseConfigured()) {
    const trans = typeof transNo === 'string' ? transNo.trim() : '';
    if (!trans) throw Object.assign(new Error('Transaction number is required'), { status: 400 });
    const supabase = requireSupabaseClient();
    const { data: sale, error: saleError } = await supabase
      .from('sales')
      .select('custno, empno')
      .eq('transno', trans)
      .maybeSingle();
    if (saleError) throw new Error(saleError.message);
    if (!sale) throw Object.assign(new Error('Sale transaction not found'), { status: 404 });
    const [{ data: customer, error: customerError }, { data: employee, error: employeeError }] =
      await Promise.all([
        supabase.from('customer').select('is_deleted').eq('custno', sale.custno).maybeSingle(),
        supabase.from('employee').select('is_deleted, sepdate').eq('empno', sale.empno).maybeSingle(),
      ]);
    if (customerError) throw new Error(customerError.message);
    if (employeeError) throw new Error(employeeError.message);
    if (!customer || customer.is_deleted) {
      throw Object.assign(new Error('Cannot restore sale: referenced customer is inactive or missing'), { status: 409 });
    }
    if (!employee || employee.is_deleted || employee.sepdate) {
      throw Object.assign(new Error('Cannot restore sale: referenced employee is inactive or missing'), { status: 409 });
    }
    const { data, error } = await supabase.rpc('restore_sale', {
      p_transno: trans,
      p_stamp: formatJobStamp('EDITED', actor),
    });
    if (error) throwSupabaseWriteError(error);
    if (!data) throw Object.assign(new Error('Sale transaction not found'), { status: 404 });
    return { transNo: trans, status: 'Active', stamp: data.stamp };
  }
  const db = getSqliteDb();
  setAuditActor(actor);

  const trimmedTrans = typeof transNo === 'string' ? transNo.trim() : '';
  if (!trimmedTrans) {
    const err = new Error('Transaction number is required');
    (err as any).status = 400;
    throw err;
  }

  const existing = db.prepare('SELECT * FROM SALES WHERE transNo = ?').get(trimmedTrans) as any;
  if (!existing) {
    const err = new Error('Sale transaction not found');
    (err as any).status = 404;
    throw err;
  }

  if (existing.status === 'Active') {
    const err = new Error('Sale transaction is already active');
    (err as any).status = 400;
    throw err;
  }

  const stamp = formatJobStamp('EDITED', actor);
  db.exec('BEGIN TRANSACTION;');
  try {
    db.prepare("UPDATE SALES SET status = 'Active', stamp = ? WHERE transNo = ?")
      .run(stamp, trimmedTrans);
    db.prepare("UPDATE PAYMENT SET status = 'Active', stamp = ? WHERE transNo = ? AND status = 'Inactive' AND stamp = ?")
      .run(stamp, trimmedTrans, existing.stamp);
    db.exec('COMMIT;');
  } catch (error) {
    db.exec('ROLLBACK;');
    throw error;
  }

  return {
    transNo: trimmedTrans,
    status: 'Active',
    stamp,
  };
}

export async function getAuditLogs({
  userId,
  action,
  tableName,
  startDate,
  endDate,
  search,
  page = 1,
  limit = 25,
}: {
  userId?: string;
  action?: string;
  tableName?: string;
  startDate?: string;
  endDate?: string;
  search?: string;
  page?: number;
  limit?: number;
} = {}) {
  const safePage = Number.isInteger(page) && page > 0 ? page : 1;
  const safeLimit = Number.isInteger(limit) && limit > 0 && limit <= 100 ? limit : 25;
  const offset = (safePage - 1) * safeLimit;

  const isDate = (v: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
  };

  const start = typeof startDate === 'string' && startDate.trim() ? startDate.trim() : null;
  const end = typeof endDate === 'string' && endDate.trim() ? endDate.trim() : null;

  if (start && !isDate(start)) {
    const err = new Error('Invalid startDate (expected YYYY-MM-DD)');
    (err as any).status = 400;
    throw err;
  }
  if (end && !isDate(end)) {
    const err = new Error('Invalid endDate (expected YYYY-MM-DD)');
    (err as any).status = 400;
    throw err;
  }
  if (start && end && start > end) {
    const err = new Error('startDate must be less than or equal to endDate');
    (err as any).status = 400;
    throw err;
  }

  if (isSupabaseConfigured()) {
    const supabase = requireSupabaseClient();
    let query = supabase
      .from('v_audit_log_viewer')
      .select(
        'audit_id, created_at, performed_by, module_table, record_pk, raw_action, action_category, old_values, new_values',
        { count: 'exact' }
      )
      .order('created_at', { ascending: false })
      .order('audit_id', { ascending: false });
    if (userId?.trim()) query = query.ilike('performed_by', `%${userId.trim()}%`);
    if (action?.trim()) query = query.eq('action_category', action.trim().toUpperCase());
    if (tableName?.trim()) query = query.ilike('module_table', tableName.trim());
    if (start) query = query.gte('created_at', `${start}T00:00:00.000Z`);
    if (end) {
      const endExclusive = new Date(Date.parse(`${end}T00:00:00.000Z`) + 86400000).toISOString();
      query = query.lt('created_at', endExclusive);
    }
    if (search?.trim()) {
      const escaped = search.trim().replace(/[(),\\]/g, '\\$&');
      query = query.or(
        `performed_by.ilike.%${escaped}%,module_table.ilike.%${escaped}%,record_pk.ilike.%${escaped}%,raw_action.ilike.%${escaped}%`
      );
    }
    const from = (safePage - 1) * safeLimit;
    const { data, error, count } = await query.range(from, from + safeLimit - 1);
    if (error) throw new Error(`Audit log query failed: ${error.message}`);
    const logs = (data || []).map((row: any) => ({
      id: row.audit_id,
      performedBy: row.performed_by,
      action: row.raw_action,
      tableName: row.module_table,
      recordId: row.record_pk,
      details: { before: row.old_values, after: row.new_values },
      timestamp: row.created_at,
    }));
    const total = Number(count || 0);
    return {
      logs,
      total,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.max(1, Math.ceil(total / safeLimit)),
    };
  }

  const db = getSqliteDb();
  const clauses: string[] = [];
  const params: any[] = [];

  if (userId && userId.trim()) {
    clauses.push('LOWER(performedBy) LIKE ?');
    params.push(`%${userId.trim().toLowerCase()}%`);
  }
  if (action && action.trim()) {
    const normalizedAction = action.trim().toUpperCase();
    const actionAliases: Record<string, string[]> = {
      CREATED: ['CREATED', 'INSERT'],
      EDITED: ['EDITED', 'UPDATE', 'RIGHTS_UPDATED', 'BLOCKED', 'UNBLOCKED'],
      DELETED: ['DELETED', 'DELETE'],
      RESTORED: ['RESTORED', 'RESTORE'],
    };
    const aliases = actionAliases[normalizedAction];
    if (aliases) {
      const placeholders = aliases.map(() => '?').join(', ');
      clauses.push(`UPPER(action) IN (${placeholders})`);
      params.push(...aliases);
    } else {
      clauses.push('UPPER(action) = ?');
      params.push(normalizedAction);
    }
  }
  if (tableName && tableName.trim()) {
    clauses.push('UPPER(tableName) = ?');
    params.push(tableName.trim().toUpperCase());
  }
  if (start) {
    clauses.push('timestamp >= ?');
    params.push(start);
  }
  if (end) {
    clauses.push("timestamp < date(?, '+1 day')");
    params.push(end);
  }
  if (search && search.trim()) {
    const pattern = `%${search.trim().toLowerCase()}%`;
    clauses.push(
      "(LOWER(performedBy) LIKE ? OR LOWER(tableName) LIKE ? OR LOWER(recordId) LIKE ? OR LOWER(COALESCE(details, '')) LIKE ?)"
    );
    params.push(pattern, pattern, pattern, pattern);
  }

  const whereSql = clauses.length > 0 ? 'WHERE ' + clauses.join(' AND ') : '';
  const countRow = db.prepare(`SELECT COUNT(*) AS total FROM audit_log ${whereSql}`).get(...params) as any;
  const total = Number(countRow?.total || 0);

  const rows = db
    .prepare(
      `SELECT id, performedBy, action, tableName, recordId, details, timestamp
       FROM audit_log
       ${whereSql}
       ORDER BY timestamp DESC, id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, safeLimit, offset) as any[];

  return {
    logs: rows,
    total,
    page: safePage,
    limit: safeLimit,
    totalPages: Math.max(1, Math.ceil(total / safeLimit)),
  };
}

export async function getAuditFilterOptions(): Promise<{ tableNames: string[] }> {
  if (isSupabaseConfigured()) {
    const { data, error } = await requireSupabaseClient()
      .from('v_audit_log_viewer')
      .select('module_table')
      .not('module_table', 'is', null)
      .order('module_table', { ascending: true });
    if (error) throw new Error(`Audit log filter options query failed: ${error.message}`);
    return {
      tableNames: [...new Set(
        (data || [])
          .map((row: { module_table: string | null }) => row.module_table?.trim())
          .filter((tableName): tableName is string => Boolean(tableName))
      )],
    };
  }

  const db = getSqliteDb();
  const rows = db
    .prepare(
      `SELECT DISTINCT tableName
       FROM audit_log
       WHERE tableName IS NOT NULL AND trim(tableName) <> ''
       ORDER BY tableName`
    )
    .all() as Array<{ tableName: string }>;

  return {
    tableNames: rows
      .map((row) => row.tableName)
      .filter((tableName): tableName is string => typeof tableName === 'string' && tableName.trim() !== ''),
  };
}
