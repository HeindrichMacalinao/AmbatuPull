import { NextResponse } from 'next/server';
import { softDeleteSale, updateSale, getUserGrantedRights } from '@/lib/erp-db';

async function assertSaleRight(request: Request, rightCode: 'sale.delete' | 'sale.edit') {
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

export async function DELETE(
  request: Request,
  context: { params: Promise<{ transNo: string }> }
) {
  try {
    await assertSaleRight(request, 'sale.delete');
    const { transNo } = await context.params;
    const actor = request.headers.get('x-user-email') || request.headers.get('x-user-role') || 'system';
    const sale = await softDeleteSale({ transNo, actor });
    return NextResponse.json({ message: 'Sale deleted successfully', sale, ...sale });
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Failed to delete sale' },
      { status: err.status || 500 }
    );
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ transNo: string }> }
) {
  try {
    await assertSaleRight(request, 'sale.edit');
    const { transNo } = await context.params;
    const body = await request.json().catch(() => null);

    const salesDate = typeof body?.salesDate === 'string' ? body.salesDate.trim() : '';
    const custNo = typeof body?.custNo === 'string' ? body.custNo.trim() : '';
    const empNo = typeof body?.empNo === 'string' ? body.empNo.trim() : '';
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(salesDate) ? new Date(`${salesDate}T00:00:00Z`) : null;
    const validDate = parsed !== null && !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(salesDate);

    if (!validDate || !custNo || !empNo) {
      return NextResponse.json(
        { error: 'Valid salesDate (YYYY-MM-DD), custNo, and empNo are required' },
        { status: 400 }
      );
    }

    const actor = request.headers.get('x-user-email') || request.headers.get('x-user-role') || 'system';
    const sale = await updateSale({ transNo, salesDate, custNo, empNo, actor });
    return NextResponse.json({ message: 'Sale updated successfully', sale });
  } catch (err: any) {
    console.error('[API PATCH /api/sales/:transNo] error:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to update sale' },
      { status: err.status || 500 }
    );
  }
}
