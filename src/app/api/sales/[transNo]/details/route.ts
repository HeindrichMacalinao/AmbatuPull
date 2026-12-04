import { NextResponse } from 'next/server';
import { getSaleDetails, addSaleDetail, getUserGrantedRights } from '@/lib/erp-db';

async function assertSaleDetailRight(request: Request, rightCode: 'saledetail.view' | 'saledetail.add') {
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

export async function GET(
  request: Request,
  context: { params: Promise<{ transNo: string }> }
) {
  try {
    await assertSaleDetailRight(request, 'saledetail.view');
    const { transNo } = await context.params;
    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status') || undefined;
    const role = request.headers.get('x-user-role') || 'User';

    const result = await getSaleDetails({ transNo, status, role });
    return NextResponse.json(result);
  } catch (err: any) {
    console.error('[API GET /api/sales/[transNo]/details] error:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to retrieve sale details' },
      { status: err.status || 500 }
    );
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ transNo: string }> }
) {
  try {
    await assertSaleDetailRight(request, 'saledetail.add');
    const { transNo } = await context.params;
    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
    }

    const prodCode = typeof body?.prodCode === 'string' ? body.prodCode.trim() : '';
    const rawQty = body?.quantity;
    const quantity = typeof rawQty === 'boolean' ? NaN : Number(rawQty);

    if (!prodCode || !Number.isInteger(quantity) || quantity <= 0) {
      return NextResponse.json(
        { error: 'prodCode and positive integer quantity are required' },
        { status: 400 }
      );
    }

    const actor = request.headers.get('x-user-email') || request.headers.get('x-user-role') || 'system';
    const detail = await addSaleDetail({ transNo, prodCode, quantity, actor });

    return NextResponse.json(
      { message: 'Sale line item added successfully', detail, ...detail },
      { status: 201 }
    );
  } catch (err: any) {
    console.error('[API POST /api/sales/[transNo]/details] error:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to add sale line item' },
      { status: err.status || 500 }
    );
  }
}
