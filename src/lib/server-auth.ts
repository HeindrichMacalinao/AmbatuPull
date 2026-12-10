import { getUserById } from '@/lib/erp-db';
import { verifySessionToken } from '@/db/sessionTokens.cjs';
import type { AppUser } from '@/types/erp';

function getCookieValue(request: Request, name: string): string | null {
  const cookieHeader = request.headers.get('cookie');
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    return part.slice(separator + 1).trim();
  }
  return null;
}

export async function getAuthenticatedUser(request: Request): Promise<AppUser | null> {
  const session = verifySessionToken(getCookieValue(request, 'erp_session'));
  if (!session) return null;

  const user = await getUserById(session.userId);
  if (
    !user ||
    user.userId !== session.userId ||
    user.status !== 'Active' ||
    user.isBlocked
  ) {
    return null;
  }
  return user;
}
