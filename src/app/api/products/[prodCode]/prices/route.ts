import { NextResponse } from 'next/server';
import { getSqliteDb, getUserGrantedRights, isSupabaseConfigured } from '@/lib/erp-db';
import { getAdminClient } from '@/lib/supabase/admin';

async function assertPriceMutation(request: Request, rightCode: 'price.add' | 'price.edit' | 'price.delete') {
  const role = request.headers.get('x-user-role') || 'User';
  if (role === 'Admin' || role === 'Superadmin') return;
  if (role !== 'User') throw Object.assign(new Error('Forbidden'), { status: 403 });
  const userId = Number(request.headers.get('x-user-id'));
  if (!Number.isInteger(userId) || userId <= 0) throw Object.assign(new Error('Unauthorized: user identity is required'), { status: 401 });
  const rights = await getUserGrantedRights(userId);
  if (!rights.includes(rightCode) && !rights.includes('*')) {
    throw Object.assign(new Error(`Forbidden: missing required permission '${rightCode}'`), { status: 403 });
  }
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ prodCode: string }> }
) {
  try {
    const { prodCode } = await params;
    const role = request.headers.get('x-user-role') || 'User';
    const isAdmin = role === 'Admin' || role === 'Superadmin';
    const status = new URL(request.url).searchParams.get('status');
    if (isSupabaseConfigured()) {
      let query = getAdminClient()
        .from('pricehist')
        .select('prodcode, effdate, unitprice, is_deleted, stamp')
        .eq('prodcode', prodCode)
        .order('effdate', { ascending: false });
      if (!isAdmin) query = query.eq('is_deleted', false);
      else if (status === 'Active') query = query.eq('is_deleted', false);
      else if (status === 'Inactive') query = query.eq('is_deleted', true);
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      const prices = (data || []).map((row: any) => {
        const base = { prodCode: row.prodcode, effDate: row.effdate, unitPrice: Number(row.unitprice) };
        return isAdmin
          ? { ...base, status: row.is_deleted ? 'Inactive' : 'Active', stamp: row.stamp }
          : base;
      });
      return NextResponse.json({ prices });
    }
    const db = getSqliteDb();
    let query = 'SELECT prodCode, effDate, unitPrice, status, stamp FROM PRICEHIST WHERE prodCode = ?';
    const queryParams: Array<string> = [prodCode];
    if (!isAdmin) {
      query += " AND status = 'Active'";
    } else if (status && ['Active', 'Inactive'].includes(status)) {
      query += ' AND status = ?';
      queryParams.push(status);
    }
    query += ' ORDER BY effDate DESC';
    const rows = db.prepare(query).all(...queryParams) as Array<{ prodCode: string; effDate: string; unitPrice: number; status: string; stamp: string }>;
    if (!isAdmin) {
      return NextResponse.json({
        prices: rows.map((row) => ({
          prodCode: row.prodCode,
          effDate: row.effDate,
          unitPrice: Number(row.unitPrice),
        })),
      });
    }
    return NextResponse.json({ prices: rows.map((row) => ({ ...row, unitPrice: Number(row.unitPrice) })) });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to retrieve price history' }, { status: err.status || 500 });
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ prodCode: string }> }
) {
  try {
    await assertPriceMutation(request, 'price.add');
    const { prodCode } = await params;
    const body = await request.json();
    const effDate = typeof body.effDate === 'string' ? body.effDate.trim() : '';
    const unitPrice = Number(body.unitPrice);
    if (!effDate) return NextResponse.json({ error: 'Effective date is required.' }, { status: 400 });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effDate)) return NextResponse.json({ error: 'Effective date is invalid.' }, { status: 400 });
    if (!Number.isFinite(unitPrice) || unitPrice <= 0) return NextResponse.json({ error: 'Unit price must be greater than zero.' }, { status: 400 });

    if (isSupabaseConfigured()) {
      const supabase = getAdminClient();
      const { data: product, error: productError } = await supabase
        .from('product')
        .select('prodcode')
        .eq('prodcode', prodCode)
        .maybeSingle();
      if (productError) throw new Error(productError.message);
      if (!product) return NextResponse.json({ error: 'Product not found' }, { status: 404 });
      const { data: existing, error: duplicateError } = await supabase
        .from('pricehist')
        .select('prodcode')
        .eq('prodcode', prodCode)
        .eq('effdate', effDate)
        .maybeSingle();
      if (duplicateError) throw new Error(duplicateError.message);
      if (existing) {
        return NextResponse.json(
          { error: 'A price record already exists for this effective date.' },
          { status: 400 }
        );
      }
      const actor = request.headers.get('x-user-email') || request.headers.get('x-user-role') || 'system';
      const stamp = `CREATED ${actor} ${new Date().toISOString()}`;
      const { data: price, error } = await supabase
        .from('pricehist')
        .insert({ prodcode: prodCode, effdate: effDate, unitprice: unitPrice, is_deleted: false, stamp })
        .select('prodcode, effdate, unitprice, is_deleted, stamp')
        .single();
      if (error) {
        if (error.code === '23505') {
          return NextResponse.json(
            { error: 'A price record already exists for this effective date.' },
            { status: 400 }
          );
        }
        throw new Error(error.message);
      }
      return NextResponse.json(
        {
          message: 'Price record created successfully',
          price: {
            prodCode: price.prodcode,
            effDate: price.effdate,
            unitPrice: Number(price.unitprice),
            status: price.is_deleted ? 'Inactive' : 'Active',
            stamp: price.stamp,
          },
        },
        { status: 201 }
      );
    }
    const db = getSqliteDb();
    const product = db.prepare('SELECT 1 FROM PRODUCT WHERE prodCode = ?').get(prodCode);
    if (!product) return NextResponse.json({ error: 'Product not found' }, { status: 404 });

    const duplicate = db.prepare('SELECT 1 FROM PRICEHIST WHERE prodCode = ? AND effDate = ?').get(prodCode, effDate);
    if (duplicate) return NextResponse.json({ error: 'A price record already exists for this effective date.' }, { status: 400 });

    const actor = request.headers.get('x-user-email') || request.headers.get('x-user-role') || 'system';
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    let hours = now.getHours();
    const ampm = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12 || 12;
    const stamp = `CREATED ${actor} ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(hours)}:${pad(now.getMinutes())} ${ampm}`;

    db.prepare("INSERT INTO PRICEHIST (prodCode, effDate, unitPrice, status, stamp) VALUES (?, ?, ?, 'Active', ?)").run(prodCode, effDate, unitPrice, stamp);
    const price = db.prepare('SELECT prodCode, effDate, unitPrice, status, stamp FROM PRICEHIST WHERE prodCode = ? AND effDate = ?').get(prodCode, effDate) as any;
    return NextResponse.json({ message: 'Price record created successfully', price: { ...price, unitPrice: Number(price.unitPrice) } }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to create price record' }, { status: err.status || 500 });
  }
}
