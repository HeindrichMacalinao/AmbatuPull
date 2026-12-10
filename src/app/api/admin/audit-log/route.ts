import { NextResponse } from 'next/server';
import { getAuditLogs } from '@/lib/erp-db';

export async function GET(request: Request) {
  try {
    const role = request.headers.get('x-user-role');
    if (!role) {
      return NextResponse.json({ error: 'Unauthorized: authentication required' }, { status: 401 });
    }
    if (role !== 'Superadmin') {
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

    return NextResponse.json(result);
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Failed to retrieve audit logs' },
      { status: err.status || 500 }
    );
  }
}
