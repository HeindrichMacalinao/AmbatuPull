import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/server-auth';

const publicApiPaths = new Set([
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/forgot-password',
  '/api/auth/reset-password',
  '/api/health',
]);

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (publicApiPaths.has(pathname)) return NextResponse.next();

  const user = await getAuthenticatedUser(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized: authentication required' }, { status: 401 });
  }

  const isAdmin = user.role === 'Admin' || user.role === 'Superadmin';
  if (pathname === '/api/test-email' && !isAdmin) {
    return NextResponse.json({ error: 'Forbidden: administrator access required' }, { status: 403 });
  }
  if (pathname.startsWith('/api/admin/') && user.role !== 'Superadmin') {
    return NextResponse.json({ error: 'Forbidden: Superadmin access required' }, { status: 403 });
  }
  const userManagementPath = pathname === '/api/users' || pathname.startsWith('/api/users/');
  const selfRightsRead =
    request.method === 'GET' &&
    /^\/api\/users\/\d+\/rights$/.test(pathname) &&
    Number(pathname.split('/')[3]) === user.userId;

  if (userManagementPath && !isAdmin && !selfRightsRead) {
    return NextResponse.json({ error: 'Forbidden: administrator access required' }, { status: 403 });
  }

  const headers = new Headers(request.headers);
  headers.set('x-user-id', String(user.userId));
  headers.set('x-user-role', user.role);
  headers.set('x-user-email', user.email);

  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: '/api/:path*',
};
