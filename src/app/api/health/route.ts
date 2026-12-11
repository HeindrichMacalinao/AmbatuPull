import { NextResponse } from 'next/server';
import { isSupabaseConfigured } from '@/lib/erp-db';
import { getAdminClient } from '@/lib/supabase/admin';

export async function GET() {
  const started = Date.now();
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      {
        status: 'error',
        database: {
          activeEngine: 'PostgreSQL (Supabase)',
          configured: false,
          connected: false,
          error: 'Supabase PostgreSQL is not configured.',
        },
      },
      { status: 503 }
    );
  }

  try {
    const supabase = getAdminClient();
    const [customerResult, productResult, salesResult, userResult] = await Promise.all([
      supabase.from('customer').select('custno', { count: 'exact', head: true }),
      supabase.from('product').select('prodcode', { count: 'exact', head: true }),
      supabase.from('sales').select('transno', { count: 'exact', head: true }),
      supabase.from('app_user').select('userId', { count: 'exact', head: true }),
    ]);
    const failed = [customerResult, productResult, salesResult, userResult].find(
      (result) => result.error
    );
    if (failed?.error) throw new Error(failed.error.message);

    return NextResponse.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      latencyMs: Date.now() - started,
      database: {
        activeEngine: 'Supabase PostgreSQL',
        connected: true,
        recordCounts: {
          customers: customerResult.count ?? 0,
          products: productResult.count ?? 0,
          sales: salesResult.count ?? 0,
          users: userResult.count ?? 0,
        },
      },
      version: '1.0.0-hope-erp',
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'PostgreSQL connection failed';
    console.error('[API GET /api/health] PostgreSQL check failed:', message);
    return NextResponse.json(
      {
        status: 'error',
        timestamp: new Date().toISOString(),
        latencyMs: Date.now() - started,
        database: {
          activeEngine: 'Supabase PostgreSQL',
          connected: false,
          error: 'PostgreSQL connection failed',
        },
      },
      { status: 503 }
    );
  }
}
