import { NextResponse } from 'next/server';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createPool, getPool } from '@/db/pool.js';
import {
  getJobHistory,
  getSqliteDb,
  getUserGrantedRights,
  isSupabaseConfigured,
} from '@/lib/erp-db';
import { getAuthenticatedUser } from '@/lib/server-auth';
import { canViewReport } from '@/db/reportAccess.cjs';
import {
  validateAsOfDate,
  validateDateRange,
  validateEmployeeNumber,
  validateTopN,
} from '@/db/reportParams.cjs';

export const dynamic = 'force-dynamic';

const REPORTS = {
  top_customers: { right: 'report.top_customers', query: '01_top_customers.sql' },
  product_master_list: { right: 'report.product_master', query: '02_product_master_list.sql' },
  top_products: { right: 'report.top_products', query: '03_top_products.sql' },
  active_employees: { right: 'report.active_emp', query: '04_active_employees.sql' },
  all_employees: { right: 'report.all_emp', query: '05_all_employees.sql' },
  employee_job_history: { right: 'report.emp_job_history', query: '06_employee_job_history.sql' },
  top_sales: { right: 'report.top_sales', query: '07_top_sales.sql' },
} as const;

type ReportId = keyof typeof REPORTS;
type UserRole = 'Admin' | 'Superadmin' | 'User';
type RequestIdentity = { role: UserRole; userId: number };
type DefaultDateRange = { defaultFrom: string; defaultTo: string; notice?: string };

class ReportRequestError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

async function getIdentity(request: Request): Promise<RequestIdentity> {
  const user = await getAuthenticatedUser(request);
  if (!user || (user.role !== 'Admin' && user.role !== 'Superadmin' && user.role !== 'User')) {
    throw new ReportRequestError('Authentication is required to view reports', 401);
  }
  return { role: user.role, userId: user.userId };
}

async function getAllowedReports(identity: RequestIdentity): Promise<ReportId[]> {
  const rights = await getUserGrantedRights(identity.userId);
  return (Object.keys(REPORTS) as ReportId[]).filter((report) =>
    canViewReport(
      identity.role,
      REPORTS[report].right,
      rights,
      report === 'employee_job_history'
    )
  );
}

async function assertReportAccess(identity: RequestIdentity, report: ReportId) {
  const rights = await getUserGrantedRights(identity.userId);
  if (
    !canViewReport(
      identity.role,
      REPORTS[report].right,
      rights,
      report === 'employee_job_history'
    )
  ) {
    throw new ReportRequestError('You do not have permission to view this report', 403);
  }
}

function getQuery(report: ReportId, postgres: boolean): string {
  const dialect = postgres ? 'postgres' : 'sqlite';
  return readFileSync(
    path.join(process.cwd(), 'db', 'reports', dialect, REPORTS[report].query),
    'utf8'
  );
}

function hasDirectPostgresConfig(): boolean {
  return Boolean(
    process.env.DATABASE_URL?.trim() ||
      process.env.POSTGRES_URL?.trim() ||
      process.env.DB_HOST?.trim() ||
      process.env.PGHOST?.trim()
  );
}

function getPostgresPool() {
  if (!hasDirectPostgresConfig()) {
    throw new ReportRequestError(
      'PostgreSQL reports require a direct database connection (DATABASE_URL, POSTGRES_URL, DB_HOST, or PGHOST).',
      503
    );
  }
  createPool();
  return getPool();
}

async function queryPostgres(query: string, params: unknown[]) {
  try {
    return await getPostgresPool().query(query, params);
  } catch (error) {
    if (error instanceof ReportRequestError) throw error;
    console.error('[API GET /api/reports] PostgreSQL query failed:', error);
    throw new ReportRequestError(
      'PostgreSQL report data is unavailable. Verify database connectivity and the lowercase Supabase ERP schema.',
      503
    );
  }
}

async function runQuery(
  report: ReportId,
  params: unknown[],
  sqliteParams: Record<string, string | number | bigint> = {}
): Promise<Record<string, unknown>[]> {
  const postgres = isSupabaseConfigured();
  const query = getQuery(report, postgres);

  if (postgres) {
    const result = await queryPostgres(query, params);
    return result.rows as Record<string, unknown>[];
  }

  const statement = getSqliteDb().prepare(query);
  return statement.all(sqliteParams) as Record<string, unknown>[];
}

function getBusinessDate(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

async function getDefaultDateRange(includeSalesReports: boolean): Promise<DefaultDateRange> {
  const today = getBusinessDate();
  if (!includeSalesReports) return { defaultFrom: today, defaultTo: today };

  if (isSupabaseConfigured()) {
    try {
      const result = await queryPostgres(
        'SELECT MIN(salesdate) AS "startDate" FROM public.sales WHERE NOT COALESCE(is_deleted, false)',
        []
      );
      const value = result.rows[0]?.startDate;
      const startDate =
        value instanceof Date
          ? value.toISOString().slice(0, 10)
          : typeof value === 'string'
            ? value.slice(0, 10)
            : today;
      const defaultFrom = startDate <= today ? startDate : today;
      return { defaultFrom, defaultTo: today };
    } catch (error) {
      const notice =
        error instanceof ReportRequestError
          ? error.message
          : 'PostgreSQL reports are unavailable. Verify the direct connection and lowercase Supabase ERP schema.';
      return { defaultFrom: today, defaultTo: today, notice };
    }
  }

  const row = getSqliteDb()
    .prepare("SELECT MIN(salesDate) AS startDate FROM SALES WHERE status = 'Active'")
    .get() as { startDate?: string | null } | undefined;
  const startDate =
    typeof row?.startDate === 'string' ? row.startDate.slice(0, 10) : today;
  return {
    defaultFrom: startDate <= today ? startDate : today,
    defaultTo: today,
  };
}

async function getEmployeeOptions(postgres: boolean) {
  if (postgres) {
    const result = await queryPostgres(
      'SELECT empno AS "empNo", lastname AS "lastName", firstname AS "firstName" FROM public.employee WHERE NOT COALESCE(is_deleted, false) ORDER BY lastname, firstname, empno',
      []
    );
    return result.rows as Record<string, unknown>[];
  }

  return getSqliteDb()
    .prepare(
      'SELECT empNo, lastName, firstName FROM EMPLOYEE ORDER BY lastName, firstName, empNo'
    )
    .all() as Record<string, unknown>[];
}

export async function GET(request: Request) {
  try {
    const identity = await getIdentity(request);
    const { searchParams } = new URL(request.url);
    const requestedReport = searchParams.get('report');

    if (!requestedReport) {
      const reports = await getAllowedReports(identity);
      const hasSalesReports = reports.some(
        (report) =>
          report === 'top_customers' || report === 'top_products' || report === 'top_sales'
      );
      return NextResponse.json({
        reports,
        ...(await getDefaultDateRange(hasSalesReports)),
      });
    }

    if (!Object.hasOwn(REPORTS, requestedReport)) {
      throw new ReportRequestError('Unknown report', 404);
    }
    const report = requestedReport as ReportId;
    await assertReportAccess(identity, report);

    const postgres = isSupabaseConfigured();
    if (report === 'employee_job_history') {
      const empNo = searchParams.get('empNo');
      if (!empNo) {
        return NextResponse.json({ employees: await getEmployeeOptions(postgres), rows: [] });
      }

      const employeeNumber = validateEmployeeNumber(empNo);
      if (!postgres) {
        const employee = getSqliteDb()
          .prepare('SELECT empNo, lastName, firstName FROM EMPLOYEE WHERE empNo = ?')
          .get(employeeNumber) as
          | { empNo: string; lastName: string | null; firstName: string | null }
          | undefined;
        if (!employee) {
          throw new ReportRequestError('Employee not found', 404);
        }

        const history = await getJobHistory({
          empNo: employeeNumber,
          status: 'all',
          role: 'Admin',
        });
        const rows = history.history
          .map((row) => ({
            empNo: employee.empNo,
            lastName: employee.lastName,
            firstName: employee.firstName,
            jobCode: row.jobCode,
            jobDesc: row.jobDesc,
            deptCode: row.deptCode,
            deptName: row.deptName,
            effDate: row.effDate,
            salary: row.salary,
            historyStatus: row.status,
            hasJobHistory: true,
          }))
          .sort(
            (a, b) =>
              a.effDate.localeCompare(b.effDate) || a.jobCode.localeCompare(b.jobCode)
          );
        return NextResponse.json({ rows });
      }

      const rows = await runQuery(report, [employeeNumber], { emp_no: employeeNumber });
      if (rows.length === 0) {
        throw new ReportRequestError('Employee not found', 404);
      }
      return NextResponse.json({ rows });
    }

    if (report === 'product_master_list') {
      const asOfDate = validateAsOfDate(getBusinessDate());
      const rows = await runQuery(report, [asOfDate], { as_of_date: asOfDate });
      return NextResponse.json({ rows });
    }

    if (report === 'top_customers' || report === 'top_products' || report === 'top_sales') {
      const { start_date, end_date } = validateDateRange(
        searchParams.get('from') || '',
        searchParams.get('to') || ''
      );
      const topN = validateTopN(searchParams.get('topN') || '');
      const rows = await runQuery(
        report,
        [start_date, end_date, topN],
        { start_date, end_date, top_n: BigInt(topN) }
      );
      return NextResponse.json({ rows });
    }

    const rows = await runQuery(report, []);
    return NextResponse.json({ rows });
  } catch (error) {
    if (error instanceof ReportRequestError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (
      typeof error === 'object' &&
      error !== null &&
      'status' in error &&
      typeof error.status === 'number' &&
      error.status >= 400 &&
      error.status < 500
    ) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : 'Report request was rejected' },
        { status: error.status }
      );
    }
    if (error instanceof TypeError || error instanceof RangeError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error('[API GET /api/reports] error:', error);
    return NextResponse.json({ error: 'Failed to retrieve report data' }, { status: 500 });
  }
}
