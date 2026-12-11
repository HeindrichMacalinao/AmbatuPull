import { NextResponse } from 'next/server';
import { getAuditFilterOptions, getAuditLogs, getUsers } from '@/lib/erp-db';
import { getAuthenticatedUser } from '@/lib/server-auth';

export async function GET(request: Request) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized: authentication required' }, { status: 401 });
    }
    if (user.role !== 'Superadmin') {
      return NextResponse.json({ error: 'Forbidden: Superadmin access required' }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const result = await getAuditLogs({
      userId: searchParams.get('userId') || undefined,
      action: searchParams.get('action') || undefined,
      tableName: searchParams.get('tableName') || undefined,
      startDate: searchParams.get('startDate') || undefined,
      endDate: searchParams.get('endDate') || undefined,
      search: searchParams.get('search') || undefined,
      page: Number(searchParams.get('page') || 1),
      limit: Number(searchParams.get('limit') || 25),
    });

    const users = await getUsers();
    const { tableNames } = await getAuditFilterOptions();

    return NextResponse.json({
      ...result,
      users: users.map((item) => ({
        userId: item.userId,
        name: `${item.firstName} ${item.lastName}`.trim(),
        email: item.email,
      })),
      tableNames,
    });
  } catch (err: any) {
    const status = err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status >= 500) console.error('[API GET /api/admin/audit-log] error:', err);
    return NextResponse.json(
      { error: status < 500 ? err.message : 'Failed to retrieve audit logs' },
      { status }
    );
  }
}
