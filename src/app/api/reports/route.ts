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

class ReportRequestError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function getIdentity(request: Request): RequestIdentity {
  const role = request.headers.get('x-user-role');
  const userId = Number(request.headers.get('x-user-id'));
  if (
    (role !== 'Admin' && role !== 'Superadmin' && role !== 'User') ||
    !Number.isInteger(userId) ||
    userId <= 0
  ) {
    throw new ReportRequestError('Authentication is required to view reports', 401);
  }
  return { role, userId };
}

async function getAllowedReports(identity: RequestIdentity): Promise<ReportId[]> {
  if (identity.role === 'Admin' || identity.role === 'Superadmin') {
    return Object.keys(REPORTS) as ReportId[];
  }

  const rights = await getUserGrantedRights(identity.userId);
  return (Object.keys(REPORTS) as ReportId[]).filter((report) => {
    const hasReportRight =
      rights.includes(REPORTS[report].right) || rights.includes('*');
    return (
      hasReportRight &&
      (report !== 'employee_job_history' ||
        rights.includes('jobhistory.view') ||
        rights.includes('*'))
    );
  });
}

async function assertReportAccess(identity: RequestIdentity, report: ReportId) {
  if (identity.role !== 'User') return;

  const rights = await getUserGrantedRights(identity.userId);
  const hasReportRight =
    rights.includes(REPORTS[report].right) || rights.includes('*');
  const hasHistoryRight =
    report !== 'employee_job_history' ||
    rights.includes('jobhistory.view') ||
    rights.includes('*');
  if (!hasReportRight || !hasHistoryRight) {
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

async function runQuery(
  report: ReportId,
  params: unknown[],
  sqliteParams: Record<string, string | number | bigint> = {}
): Promise<Record<string, unknown>[]> {
  const postgres = isSupabaseConfigured();
  const query = getQuery(report, postgres);

  if (postgres) {
    createPool();
    const result = await getPool().query(query, params);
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

async function getEmployeeOptions(postgres: boolean) {
  if (postgres) {
    createPool();
    const result = await getPool().query(
      'SELECT "empNo", "lastName", "firstName" FROM public."EMPLOYEE" ORDER BY "lastName", "firstName", "empNo"'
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
    const identity = getIdentity(request);
    const { searchParams } = new URL(request.url);
    const requestedReport = searchParams.get('report');

    if (!requestedReport) {
      return NextResponse.json({ reports: await getAllowedReports(identity) });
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
        const history = await getJobHistory({
          empNo: employeeNumber,
          status: 'all',
          role: 'Admin',
        });
        const rows = [...history.history].sort((a, b) => a.effDate.localeCompare(b.effDate));
        return NextResponse.json({ rows });
      }

      const rows = await runQuery(report, [employeeNumber], { emp_no: employeeNumber });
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
    if (error instanceof TypeError || error instanceof RangeError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error('[API GET /api/reports] error:', error);
    return NextResponse.json({ error: 'Failed to retrieve report data' }, { status: 500 });
  }
}
