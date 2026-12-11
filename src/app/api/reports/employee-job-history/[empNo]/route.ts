import { NextResponse } from 'next/server';
import { getEmployeeJobHistoryReport, getUserGrantedRights } from '@/lib/erp-db';

async function assertReportRight(request: Request, rightCode: string) {
  const role = request.headers.get('x-user-role');
  if (!role) throw Object.assign(new Error('Unauthorized: authentication required'), { status: 401 });
  if (role === 'Admin' || role === 'Superadmin') return;
  if (role !== 'User') throw Object.assign(new Error('Forbidden'), { status: 403 });
  const userId = Number(request.headers.get('x-user-id'));
  if (!Number.isInteger(userId) || userId <= 0) {
    throw Object.assign(new Error('Unauthorized: user identity is required'), { status: 401 });
  }
  const rights = await getUserGrantedRights(userId);
  if (!rights.includes(rightCode) && !rights.includes('*')) {
    throw Object.assign(new Error(`Forbidden: missing required permission '${rightCode}'`), { status: 403 });
  }
}

export async function GET(
  request: Request,
  context: { params: Promise<{ empNo: string }> }
) {
  try {
    await assertReportRight(request, 'report.emp_job_history');
    await assertReportRight(request, 'jobhistory.view');
    const { empNo } = await context.params;
    const result = await getEmployeeJobHistoryReport(empNo);
    return NextResponse.json(result);
  } catch (err: any) {
    const status = err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status >= 500) console.error('[API GET /api/reports/employee-job-history] error:', err);
    return NextResponse.json({ error: status < 500 ? err.message : 'Failed to generate report' }, { status });
  }
}
