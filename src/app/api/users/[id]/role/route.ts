import { NextResponse } from 'next/server';
import { updateUserRole } from '@/lib/erp-db';
import { getAuthenticatedUser } from '@/lib/server-auth';
import type { RoleName } from '@/types/erp';

const ROLES: RoleName[] = ['User', 'Admin', 'Superadmin'];

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const requester = await getAuthenticatedUser(request);
    if (!requester) {
      return NextResponse.json({ error: 'Unauthorized: authentication required' }, { status: 401 });
    }
    if (requester.role !== 'Superadmin') {
      return NextResponse.json({ error: 'Forbidden: only a Superadmin can assign roles' }, { status: 403 });
    }

    const userId = Number((await params).id);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      return NextResponse.json({ error: 'Invalid user ID' }, { status: 400 });
    }

    const body = await request.json().catch(() => null);
    const role = body?.role as RoleName;
    if (!ROLES.includes(role)) {
      return NextResponse.json({ error: 'Role must be User, Admin, or Superadmin' }, { status: 400 });
    }
    if (userId === requester.userId) {
      return NextResponse.json({ error: 'You cannot change your own role' }, { status: 403 });
    }

    const user = await updateUserRole(userId, role, requester.email);
    return NextResponse.json({ message: 'User role updated successfully', user });
  } catch (err: any) {
    console.error('[API PUT /api/users/:id/role] error:', err);
    const status = err.status >= 400 && err.status < 500 ? err.status : 500;
    return NextResponse.json(
      { error: status < 500 ? err.message : 'Failed to update user role' },
      { status }
    );
  }
}
