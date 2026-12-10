import { NextResponse } from 'next/server';
import { getAllPayments, recordPayment, getUserGrantedRights } from '@/lib/erp-db';

async function assertPaymentRight(request: Request, rightCode: 'sale.add') {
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
    const role = request.headers.get('x-user-role') || 'User';
    if (role === 'User') {
      const userId = Number(request.headers.get('x-user-id'));
      if (!Number.isInteger(userId) || userId <= 0) {
        return NextResponse.json({ error: 'Unauthorized: user identity is required' }, { status: 401 });
      }
      const rights = await getUserGrantedRights(userId);
      if (!rights.some((right) => right.startsWith('sale.') || right.startsWith('saledetail.') || right === '*')) {
        return NextResponse.json({ error: 'Forbidden: Sales module access required' }, { status: 403 });
      }
    }
    const result = await getAllPayments({ role });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to retrieve receipts';
    console.error('[API GET /api/payments] error:', error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    await assertPaymentRight(request, 'sale.add');
    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
    }

    const ORNo = typeof body?.ORNo === 'string' ? body.ORNo.trim() : '';
    const transNo = typeof body?.transNo === 'string' ? body.transNo.trim() : '';
    const payDate = typeof body?.payDate === 'string' ? body.payDate.trim() : '';
    const rawAmount = body?.amount;
    const parsedAmount = typeof rawAmount === 'boolean' ? NaN : Number(rawAmount);
    const amount = Number.isFinite(parsedAmount) ? Math.round(parsedAmount * 100) / 100 : NaN;

    if (!ORNo || ORNo.length > 10 || !transNo) {
      return NextResponse.json({ error: 'Valid ORNo (<=10 chars) and transNo are required' }, { status: 400 });
    }

    const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(payDate) ? new Date(`${payDate}T00:00:00Z`) : null;
    const isValidDate =
      parsedDate !== null && !Number.isNaN(parsedDate.getTime()) && parsedDate.toISOString().startsWith(payDate);

    if (!isValidDate) {
      return NextResponse.json({ error: 'Valid payDate (YYYY-MM-DD) is required' }, { status: 400 });
    }

    if (!Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json({ error: 'Payment amount must be a positive number' }, { status: 400 });
    }

    const actor = request.headers.get('x-user-email') || request.headers.get('x-user-role') || 'system';
    const payment = await recordPayment({ ORNo, transNo, payDate, amount, actor });

    return NextResponse.json(
      { message: 'Payment recorded successfully', payment, ...payment },
      { status: 201 }
    );
  } catch (err: any) {
    console.error('[API POST /api/payments] error:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to record payment' },
      { status: err.status || 500 }
    );
  }
}
