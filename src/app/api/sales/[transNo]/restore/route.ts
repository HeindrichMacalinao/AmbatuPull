import { NextResponse } from 'next/server';
import { restoreSale } from '@/lib/erp-db';

async function handleRestore(
  request: Request,
  context: { params: Promise<{ transNo: string }> }
) {
  try {
    const role = request.headers.get('x-user-role') || 'User';
    if (role !== 'Admin' && role !== 'Superadmin') {
      return NextResponse.json(
        { error: 'Forbidden: only Admin or Superadmin can restore sales' },
        { status: 403 }
      );
    }
    const { transNo } = await context.params;
    const actor = request.headers.get('x-user-email') || request.headers.get('x-user-role') || 'system';
    const sale = await restoreSale({ transNo, actor });
    return NextResponse.json({ message: 'Sale restored successfully', sale, ...sale });
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Failed to restore sale' },
      { status: err.status || 500 }
    );
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ transNo: string }> }
) {
  return handleRestore(request, context);
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ transNo: string }> }
) {
  return handleRestore(request, context);
}
