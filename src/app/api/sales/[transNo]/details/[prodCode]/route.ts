import { NextResponse } from 'next/server';
import { updateSaleDetail, softDeleteSaleDetail, getUserGrantedRights } from '@/lib/erp-db';

async function assertSaleDetailRight(request: Request, rightCode: 'saledetail.edit' | 'saledetail.delete') {
  const role = request.headers.get('x-user-role') || 'User';
  if (role === 'Admin' || role === 'Superadmin') return;

  if (role !== 'User') {
    throw Object.assign(new Error('Forbidden'), { status: 403 });
  }

  const userId = Number(request.headers.get('x-user-id'));
  if (!Number.isInteger(userId) || userId <= 0) {
    throw Object.assign(new Error('Unauthorized: user identity is required'), { status: 401 });
  }

  const rights = await getUserGrantedRights(userId);
  if (!rights.includes(rightCode) && !rights.includes('*')) {
    throw Object.assign(new Error(`Forbidden: missing required permission '${rightCode}'`), { status: 403 });
  }
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ transNo: string; prodCode: string }> }
) {
  try {
    await assertSaleDetailRight(request, 'saledetail.edit');
    const { transNo, prodCode } = await context.params;
    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
    }
    const rawQty = body?.quantity;
    const quantity = typeof rawQty === 'boolean' ? NaN : Number(rawQty);

    if (!Number.isInteger(quantity) || quantity <= 0) {
      return NextResponse.json({ error: 'Positive integer quantity is required' }, { status: 400 });
    }

    const actor = request.headers.get('x-user-email') || request.headers.get('x-user-role') || 'system';
    const detail = await updateSaleDetail({ transNo, prodCode, quantity, actor });

    return NextResponse.json({
      message: 'Sale line item updated successfully',
      detail,
      ...detail,
    });
  } catch (err: any) {
    console.error('[API PUT /api/sales/[transNo]/details/[prodCode]] error:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to update sale line item' },
      { status: err.status || 500 }
    );
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ transNo: string; prodCode: string }> }
) {
  try {
    await assertSaleDetailRight(request, 'saledetail.delete');
    const { transNo, prodCode } = await context.params;
    const actor = request.headers.get('x-user-email') || request.headers.get('x-user-role') || 'system';
    const detail = await softDeleteSaleDetail({ transNo, prodCode, actor });

    return NextResponse.json({
      message: 'Sale line item deleted successfully',
      detail,
      ...detail,
    });
  } catch (err: any) {
    console.error('[API DELETE /api/sales/[transNo]/details/[prodCode]] error:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to delete sale line item' },
      { status: err.status || 500 }
    );
  }
}
