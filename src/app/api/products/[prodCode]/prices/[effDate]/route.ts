import { NextResponse } from 'next/server';
import { getSqliteDb, getUserGrantedRights, isSupabaseConfigured } from '@/lib/erp-db';
import { getAdminClient } from '@/lib/supabase/admin';

async function assertPriceRight(request: Request, rightCode: 'price.edit' | 'price.delete') {
  const role = request.headers.get('x-user-role') || 'User';
  if (role === 'Admin' || role === 'Superadmin') return;
  if (role !== 'User') throw Object.assign(new Error('Forbidden'), { status: 403 });
  const userId = Number(request.headers.get('x-user-id'));
  if (!Number.isInteger(userId) || userId <= 0) throw Object.assign(new Error('Unauthorized: user identity is required'), { status: 401 });
  const rights = await getUserGrantedRights(userId);
  if (!rights.includes(rightCode) && !rights.includes('*')) throw Object.assign(new Error(`Forbidden: missing required permission '${rightCode}'`), { status: 403 });
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ prodCode: string; effDate: string }> }
) {
  try {
    await assertPriceRight(request, 'price.edit');
    const { prodCode, effDate } = await params;
    const body = await request.json();
    const unitPrice = Number(body.unitPrice);
    if (!Number.isFinite(unitPrice) || unitPrice <= 0) return NextResponse.json({ error: 'Unit price must be greater than zero.' }, { status: 400 });
    if (isSupabaseConfigured()) {
      const stamp = `EDITED ${request.headers.get('x-user-email') || request.headers.get('x-user-role') || 'system'} ${new Date().toISOString()}`;
      const { data: price, error } = await getAdminClient()
        .from('pricehist')
        .update({ unitprice: unitPrice, stamp })
        .eq('prodcode', prodCode)
        .eq('effdate', effDate)
        .select('prodcode, effdate, unitprice, is_deleted, stamp')
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!price) return NextResponse.json({ error: 'Price record not found' }, { status: 404 });
      return NextResponse.json({
        message: 'Price record updated successfully',
        price: {
          prodCode: price.prodcode,
          effDate: price.effdate,
          unitPrice: Number(price.unitprice),
          status: price.is_deleted ? 'Inactive' : 'Active',
          stamp: price.stamp,
        },
      });
    }
    const db = getSqliteDb();
    const existing = db.prepare('SELECT 1 FROM PRICEHIST WHERE prodCode = ? AND effDate = ?').get(prodCode, effDate);
    if (!existing) return NextResponse.json({ error: 'Price record not found' }, { status: 404 });
    const actor = request.headers.get('x-user-email') || request.headers.get('x-user-role') || 'system';
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    let hours = now.getHours();
    const ampm = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12 || 12;
    const stamp = `EDITED ${actor} ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(hours)}:${pad(now.getMinutes())} ${ampm}`;

    db.prepare('UPDATE PRICEHIST SET unitPrice = ?, stamp = ? WHERE prodCode = ? AND effDate = ?').run(unitPrice, stamp, prodCode, effDate);
    const price = db.prepare('SELECT prodCode, effDate, unitPrice, status, stamp FROM PRICEHIST WHERE prodCode = ? AND effDate = ?').get(prodCode, effDate) as any;
    return NextResponse.json({ message: 'Price record updated successfully', price: { ...price, unitPrice: Number(price.unitPrice) } });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to update price record' }, { status: err.status || 500 });
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ prodCode: string; effDate: string }> }
) {
  try {
    await assertPriceRight(request, 'price.delete');
    const { prodCode, effDate } = await params;
    if (isSupabaseConfigured()) {
      const actor = request.headers.get('x-user-email') || request.headers.get('x-user-role') || 'system';
      const { data: price, error } = await getAdminClient()
        .from('pricehist')
        .update({ is_deleted: true, stamp: `DELETED ${actor} ${new Date().toISOString()}` })
        .eq('prodcode', prodCode)
        .eq('effdate', effDate)
        .eq('is_deleted', false)
        .select('prodcode')
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!price) {
        const { data: existing, error: lookupError } = await getAdminClient()
          .from('pricehist')
          .select('prodcode, is_deleted')
          .eq('prodcode', prodCode)
          .eq('effdate', effDate)
          .maybeSingle();
        if (lookupError) throw new Error(lookupError.message);
        if (!existing) return NextResponse.json({ error: 'Price record not found' }, { status: 404 });
        return NextResponse.json({ error: 'Price record is already inactive' }, { status: 400 });
      }
      return NextResponse.json({ message: 'Price record deleted successfully' });
    }
    const db = getSqliteDb();
    const existing = db.prepare('SELECT status FROM PRICEHIST WHERE prodCode = ? AND effDate = ?').get(prodCode, effDate) as any;
    if (!existing) return NextResponse.json({ error: 'Price record not found' }, { status: 404 });
    if (existing.status === 'Inactive') return NextResponse.json({ error: 'Price record is already inactive' }, { status: 400 });

    const actor = request.headers.get('x-user-email') || request.headers.get('x-user-role') || 'system';
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    let hours = now.getHours();
    const ampm = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12 || 12;
    const stamp = `DELETED ${actor} ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(hours)}:${pad(now.getMinutes())} ${ampm}`;

    db.prepare("UPDATE PRICEHIST SET status = 'Inactive', stamp = ? WHERE prodCode = ? AND effDate = ?").run(stamp, prodCode, effDate);
    return NextResponse.json({ message: 'Price record deleted successfully' });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to delete price record' }, { status: err.status || 500 });
  }
}
