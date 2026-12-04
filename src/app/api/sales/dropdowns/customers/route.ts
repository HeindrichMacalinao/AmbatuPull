import { NextResponse } from 'next/server';
import { getCustomers } from '@/lib/erp-db';

export async function GET() {
  try {
    const result = await getCustomers({ status: 'Active', role: 'User' });
    return NextResponse.json({
      customers: result.customers.map((c: any) => ({
        custNo: c.custNo,
        custName: c.custName,
        payTerm: c.payTerm ?? null,
      })),
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Failed to retrieve customers dropdown' },
      { status: err.status || 500 }
    );
  }
}
