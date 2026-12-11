import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getUsers, createUser, isSupabaseConfigured, isPostgresConfigured } from '@/lib/erp-db';
import { getAuthenticatedUser } from '@/lib/server-auth';
import type { RoleName } from '@/types/erp';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

async function checkAdminAccess(request: Request): Promise<NextResponse | null> {
  let role: string | undefined = request.headers.get('x-user-role') || undefined;
  if (!role) {
    try {
      const cookieStore = await cookies();
      const sessionCookie = cookieStore.get('erp_session')?.value;
      if (sessionCookie) {
        const parsed = JSON.parse(Buffer.from(sessionCookie, 'base64').toString('utf8'));
        role = parsed?.role;
      }
    } catch {
      // Ignore malformed cookie
    }
  }
  if (role && role !== 'Admin' && role !== 'Superadmin') {
    return NextResponse.json(
      { error: 'Forbidden: Admin or Superadmin role required' },
      { status: 403 }
    );
  }
  return null;
}

export async function GET(request: Request) {
  try {
    const denied = await checkAdminAccess(request);
    if (denied) return denied;

    const { searchParams } = new URL(request.url);
    const search = searchParams.get('search') || undefined;
    const role = searchParams.get('role') || undefined;

    const users = await getUsers({ search, role });
    const response = NextResponse.json({
      users,
      provider: isPostgresConfigured() ? 'postgres' : isSupabaseConfigured() ? 'supabase' : 'sqlite',
    });

    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    response.headers.set('Pragma', 'no-cache');
    response.headers.set('Expires', '0');

    return response;
  } catch (err: any) {
    console.error('[API GET /api/users] error:', err);
    return NextResponse.json(
      { error: 'Failed to retrieve user accounts' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const denied = await checkAdminAccess(request);
    if (denied) return denied;

    const body = await request.json();
    const { firstName, lastName, email, password, role, empNo } = body;

    if (!firstName || !lastName || !email || !password) {
      return NextResponse.json(
        { error: 'First name, last name, email, and password are required' },
        { status: 400 }
      );
    }

    if (password.length < 8) {
      return NextResponse.json(
        { error: 'Password must be at least 8 characters long' },
        { status: 400 }
      );
    }

    const assignedRole: RoleName = role || 'User';

    if (!['User', 'Admin', 'Superadmin'].includes(assignedRole)) {
      return NextResponse.json({ error: 'Invalid role specified' }, { status: 400 });
    }

    // Only a Superadmin may create accounts with elevated roles
    if (assignedRole !== 'User') {
      const requester = await getAuthenticatedUser(request);
      if (requester?.role !== 'Superadmin') {
        return NextResponse.json(
          { error: 'Forbidden: only a Superadmin can assign Admin or Superadmin roles' },
          { status: 403 }
        );
      }
    }

    const newUser = await createUser({
      firstName,
      lastName,
      email,
      password,
      role: assignedRole,
      empNo: empNo || null,
      actor: 'admin_panel',
    });

    return NextResponse.json(
      { message: 'User account created successfully', user: newUser },
      { status: 201 }
    );
  } catch (err: any) {
    if (err.status === 409 || err.message?.includes('already registered')) {
      return NextResponse.json(
        { error: 'Email address is already in use' },
        { status: 409 }
      );
    }
    console.error('[API POST /api/users] error:', err);
    const status = err.status >= 400 && err.status < 500 ? err.status : 500;
    return NextResponse.json(
      { error: status < 500 ? err.message : 'Failed to create user' },
      { status }
    );
  }
}
