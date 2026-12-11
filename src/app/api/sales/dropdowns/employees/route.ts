import { NextResponse } from 'next/server';
import { getEmployees } from '@/lib/erp-db';

export async function GET() {
  try {
    const result = await getEmployees({ status: 'Active', role: 'User' });
    return NextResponse.json({
      employees: result.employees.map((e: any) => ({
        empNo: e.empNo,
        firstName: e.firstName,
        lastName: e.lastName,
      })),
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Failed to retrieve employees dropdown' },
      { status: err.status || 500 }
    );
  }
}
