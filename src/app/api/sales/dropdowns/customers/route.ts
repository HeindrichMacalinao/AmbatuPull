import { NextResponse } from 'next/server';
import { getCustomers } from '@/lib/erp-db';

export async function GET() {
  try {
    const customers = await getCustomers({ status: 'Active', role: 'User' });
    return NextResponse.json({
      customers: customers.map((c: any) => ({
        custNo: c.custNo,
        custName: c.custName,
        payTerms: c.payTerms ?? null,
      })),
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Failed to retrieve customers dropdown' },
      { status: err.status || 500 }
    );
  }
}
