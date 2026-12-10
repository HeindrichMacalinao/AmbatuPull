import { NextResponse } from 'next/server';
import { getNextSaleTransactionNumber, getUserGrantedRights } from '@/lib/erp-db';

export async function POST(request: Request) {
  try {
    const role = request.headers.get('x-user-role');
    if (role !== 'Admin' && role !== 'Superadmin') {
      const userId = Number(request.headers.get('x-user-id'));
      if (role !== 'User' || !Number.isInteger(userId) || userId <= 0) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }
      const rights = await getUserGrantedRights(userId);
      if (!rights.includes('sale.add') && !rights.includes('*')) {
        return NextResponse.json({ error: "Forbidden: missing required permission 'sale.add'" }, { status: 403 });
      }
    }

    const transNo = await getNextSaleTransactionNumber();
    return NextResponse.json({ transNo }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to reserve transaction number';
    console.error('[API POST /api/sales/next-number] error:', error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
