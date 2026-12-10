import { NextResponse } from 'next/server';
import { getSales, createSale, getUserGrantedRights } from '@/lib/erp-db';

async function assertSalesRight(request: Request, rightCode: 'sale.add') {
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

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const search = searchParams.get('search') || undefined;
    const status = searchParams.get('status') || undefined;
    const role = request.headers.get('x-user-role') || 'User';

    const result = await getSales({ search, status, role });
    return NextResponse.json(result);
  } catch (err: any) {
    console.error('[API GET /api/sales] error:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to retrieve sales' },
      { status: err.status || 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    await assertSalesRight(request, 'sale.add');
    const body = await request.json();

    const salesDate = typeof body.salesDate === 'string' ? body.salesDate.trim() : '';
    const custNo = typeof body.custNo === 'string' ? body.custNo.trim() : '';
    const empNo = typeof body.empNo === 'string' ? body.empNo.trim() : '';
    const transNo = typeof body.transNo === 'string' ? body.transNo.trim() : '';

    const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(salesDate) ? new Date(`${salesDate}T00:00:00Z`) : null;
    const isValidCalendarDate =
      parsedDate !== null && !Number.isNaN(parsedDate.getTime()) && parsedDate.toISOString().startsWith(salesDate);

    if (!isValidCalendarDate || !custNo || !empNo) {
      return NextResponse.json(
        { error: 'Valid salesDate (YYYY-MM-DD), custNo, and empNo are required' },
        { status: 400 }
      );
    }

    const actor = request.headers.get('x-user-email') || request.headers.get('x-user-role') || 'system';
    const sale = await createSale({ salesDate, custNo, empNo, transNo: transNo || undefined, actor });

    return NextResponse.json(
      { message: 'Sale created successfully', sale, ...sale },
      { status: 201 }
    );
  } catch (err: any) {
    console.error('[API POST /api/sales] error:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to create sale' },
      { status: err.status || 500 }
    );
  }
}
