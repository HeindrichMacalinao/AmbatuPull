import { NextResponse } from 'next/server';
import { getUserGrantedRights } from '@/lib/erp-db';
import { getAuthenticatedUser } from '@/lib/server-auth';

export async function GET(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized: authentication required' }, { status: 401 });
  }

  const rights =
    user.role === 'Admin' || user.role === 'Superadmin'
      ? ['*']
      : await getUserGrantedRights(user.userId);

  return NextResponse.json({
    user: { ...user, rights },
    role: user.role,
    rights,
  });
}
