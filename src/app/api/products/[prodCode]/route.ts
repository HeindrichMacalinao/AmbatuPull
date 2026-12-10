import { NextResponse } from 'next/server';
import { updateProduct, softDeleteProduct, restoreProduct, getSqliteDb, getUserGrantedRights, ALLOWED_PRODUCT_UNITS, isSupabaseConfigured } from '@/lib/erp-db';
import { getAdminClient } from '@/lib/supabase/admin';

async function assertEditProductRight(request: Request) {
  const role = request.headers.get('x-user-role') || 'User';
  if (role === 'Admin' || role === 'Superadmin') return;

  if (role !== 'User') {
    const error = new Error('Forbidden');
    (error as any).status = 403;
    throw error;
  }

  const userId = Number(request.headers.get('x-user-id'));
  if (!Number.isInteger(userId) || userId <= 0) {
    const error = new Error('Unauthorized: user identity is required');
    (error as any).status = 401;
    throw error;
  }

  const rights = await getUserGrantedRights(userId);
  if (!rights.includes('product.edit') && !rights.includes('*')) {
    const error = new Error("Forbidden: missing required permission 'product.edit'");
    (error as any).status = 403;
    throw error;
  }
}

async function assertDeleteProductRight(request: Request) {
  const role = request.headers.get('x-user-role') || 'User';
  if (role === 'Admin' || role === 'Superadmin') return;

  if (role !== 'User') {
    const error = new Error('Forbidden');
    (error as any).status = 403;
    throw error;
  }

  const userId = Number(request.headers.get('x-user-id'));
  if (!Number.isInteger(userId) || userId <= 0) {
    const error = new Error('Unauthorized: user identity is required');
    (error as any).status = 401;
    throw error;
  }

  const rights = await getUserGrantedRights(userId);
  if (!rights.includes('product.delete') && !rights.includes('*')) {
    const error = new Error("Forbidden: missing required permission 'product.delete'");
    (error as any).status = 403;
    throw error;
  }
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ prodCode: string }> }
) {
  try {
    const { prodCode } = await params;
    const role = request.headers.get('x-user-role') || 'User';
    const isUser = role !== 'Admin' && role !== 'Superadmin';
    if (isSupabaseConfigured()) {
      const supabase = getAdminClient();
      const { data: row, error } = await supabase
        .from('product')
        .select('prodcode, description, unit, is_deleted, stamp')
        .eq('prodcode', prodCode)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!row || (isUser && row.is_deleted)) {
        return NextResponse.json({ error: 'Product not found' }, { status: 404 });
      }
      const unitPriceQuery = await supabase
        .from('pricehist')
        .select('unitprice')
        .eq('prodcode', prodCode)
        .eq('is_deleted', false)
        .lte('effdate', new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10))
        .order('effdate', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (unitPriceQuery.error) throw new Error(unitPriceQuery.error.message);
      const product = {
        prodCode: row.prodcode,
        description: row.description,
        unit: row.unit ?? null,
        currentPrice: unitPriceQuery.data ? Number(unitPriceQuery.data.unitprice) : null,
        ...(!isUser ? { status: row.is_deleted ? 'Inactive' : 'Active', stamp: row.stamp } : {}),
      };
      return NextResponse.json({ product, ...product });
    }
    const db = getSqliteDb();

    const row = db.prepare(`
      SELECT p.prodCode, p.description, p.unit, p.status, p.stamp,
             (SELECT ph.unitPrice
              FROM PRICEHIST ph
              WHERE ph.prodCode = p.prodCode
                AND ph.effDate <= CURRENT_DATE
                AND ph.status = 'Active'
              ORDER BY ph.effDate DESC
              LIMIT 1) AS currentPrice
      FROM PRODUCT p
      WHERE p.prodCode = ?
    `).get(prodCode) as any;

    if (!row) {
      return NextResponse.json({ error: 'Product not found' }, { status: 404 });
    }

    if (isUser && row.status === 'Inactive') {
      return NextResponse.json({ error: 'Product not found' }, { status: 404 });
    }

    const currentPrice = row.currentPrice != null ? Number(row.currentPrice) : null;
    const product = isUser
      ? {
          prodCode: row.prodCode,
          description: row.description,
          unit: row.unit ?? null,
          currentPrice,
        }
      : {
          prodCode: row.prodCode,
          description: row.description,
          unit: row.unit ?? null,
          currentPrice,
          status: row.status,
          stamp: row.stamp,
        };

    return NextResponse.json({ product, ...product });
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Failed to retrieve product' },
      { status: 500 }
    );
  }
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ prodCode: string }> }
) {
  try {
    await assertEditProductRight(request);
    const { prodCode } = await params;
    const body = await request.json();

    let newProdCode: string | undefined;
    if (body.prodCode !== undefined) {
      const trimmedCode = typeof body.prodCode === 'string' ? body.prodCode.trim() : '';
      if (!trimmedCode || trimmedCode.length > 10 || !/^[A-Za-z0-9_-]+$/.test(trimmedCode)) {
        return NextResponse.json(
          { error: 'Product code is required and must contain only letters, numbers, dashes, or underscores (max 10 characters)' },
          { status: 400 }
        );
      }
      newProdCode = trimmedCode;
    }

    let description: string | undefined = undefined;
    if (body.description !== undefined) {
      const trimmedDesc = String(body.description).trim();
      if (!trimmedDesc || trimmedDesc.length > 100) {
        return NextResponse.json(
          { error: 'Description is required and must not exceed 100 characters' },
          { status: 400 }
        );
      }
      description = trimmedDesc;
    }

    let unit: string | undefined = undefined;
    if (body.unit !== undefined) {
      const trimmedUnit = String(body.unit).trim();
      const matchedUnit = ALLOWED_PRODUCT_UNITS.find((u) => u.toLowerCase() === trimmedUnit.toLowerCase());
      if (!matchedUnit) {
        return NextResponse.json(
          { error: `Invalid packaging unit. Allowed values: ${ALLOWED_PRODUCT_UNITS.join(', ')}` },
          { status: 400 }
        );
      }
      unit = matchedUnit;
    }

    const actor = request.headers.get('x-user-email') || request.headers.get('x-user-role') || 'system';

    const updated = await updateProduct({
      prodCode,
      newProdCode,
      description,
      unit,
      actor,
    });

    return NextResponse.json({
      message: 'Product updated successfully',
      product: updated,
      ...updated,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Failed to update product' },
      { status: err.status || 500 }
    );
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ prodCode: string }> }
) {
  try {
    await assertDeleteProductRight(request);
    const { prodCode } = await params;
    const actor = request.headers.get('x-user-email') || request.headers.get('x-user-role') || 'system';
    const deleted = await softDeleteProduct({ prodCode, actor });
    return NextResponse.json({ message: 'Product deleted successfully', product: deleted, ...deleted });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to delete product' }, { status: err.status || 500 });
  }
}
