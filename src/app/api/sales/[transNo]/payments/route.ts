import { NextResponse } from 'next/server';
import { getSalePayments } from '@/lib/erp-db';

export async function GET(
  request: Request,
  context: { params: Promise<{ transNo: string }> }
) {
  try {
    const { transNo } = await context.params;
    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status') || undefined;
    const role = request.headers.get('x-user-role') || 'User';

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
