import { NextResponse } from 'next/server';
import { getSalePayments, getUserGrantedRights } from '@/lib/erp-db';

async function assertSalesAccess(request: Request) {
  const role = request.headers.get('x-user-role');
  if (!role) {
    throw Object.assign(new Error('Unauthorized: authentication required'), { status: 401 });
  }
  if (role === 'Admin' || role === 'Superadmin') return role;
  if (role !== 'User') {
    throw Object.assign(new Error('Forbidden'), { status: 403 });
  }
  const userId = Number(request.headers.get('x-user-id'));
  if (!Number.isInteger(userId) || userId <= 0) {
    throw Object.assign(new Error('Unauthorized: user identity is required'), { status: 401 });
  }
  const rights = await getUserGrantedRights(userId);
  const hasSales = rights.some((r) => r.startsWith('sale.') || r.startsWith('saledetail.') || r === '*');
  if (!hasSales) {
    throw Object.assign(new Error('Forbidden: Sales module access required'), { status: 403 });
  }
  return role;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ transNo: string }> }
) {
  try {
    const role = await assertSalesAccess(request);
    const { transNo } = await context.params;
    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status') || undefined;

    const result = await getSalePayments({ transNo, status, role });
    return NextResponse.json(result);
  } catch (err: any) {
    console.error('[API GET /api/sales/[transNo]/payments] error:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to retrieve sale payments' },
      { status: err.status || 500 }
    );
  }
}
