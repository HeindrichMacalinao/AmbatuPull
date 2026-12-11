'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Search, X } from 'lucide-react';
import type { AppUser, RoleName } from '@/types/erp';
import PriceHistoryModal from '@/components/PriceHistoryModal';

type StatusFilter = 'Active' | 'Inactive' | 'All';

interface ProductRecord {
  prodCode: string;
  description: string;
  unit: string | null;
  currentPrice: number | null;
  status?: 'Active' | 'Inactive';
  stamp?: string;
}

function requestHeaders(role: RoleName, user: AppUser | null) {
  const headers: Record<string, string> = { 'x-user-role': role };
  if (user?.email) headers['x-user-email'] = user.email;
  if (user?.userId) headers['x-user-id'] = String(user.userId);
  return headers;
}

async function readError(response: Response) {
  try {
    const data = await response.json();
    return data.error || data.message || `Request failed (${response.status})`;
  } catch {
    return `Request failed (${response.status})`;
  }
}

export default function ProductManagement({ role, user }: { role: RoleName; user: AppUser | null }) {
  const isAdmin = role === 'Admin' || role === 'Superadmin';
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('Active');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const ALLOWED_UNITS = ['pcs', 'can', 'pair', 'meter', 'box', 'kg', 'set', 'License', 'Service', 'User/Mo'] as const;
  const normalizeUnit = (raw?: string | null): string => {
    const trimmed = String(raw ?? '').trim().toLowerCase();
    const match = ALLOWED_UNITS.find((u) => u.toLowerCase() === trimmed);
    return match || 'pcs';
  };

  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [counts, setCounts] = useState<Record<StatusFilter, number>>({ Active: 0, Inactive: 0, All: 0 });
  const [loading, setLoading] = useState(true);
  const hasLoadedProducts = useRef(false);
  const [error, setError] = useState('');
  const [userRights, setUserRights] = useState<string[]>([]);
  const [rightsError, setRightsError] = useState(false);
  const [rightsLoading, setRightsLoading] = useState(false);
  const [formMode, setFormMode] = useState<'add' | 'edit' | null>(null);
  const [selected, setSelected] = useState<ProductRecord | null>(null);
  const [prodCode, setProdCode] = useState('');
  const [description, setDescription] = useState('');
  const [unit, setUnit] = useState('pcs');
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [confirmation, setConfirmation] = useState<{ product: ProductRecord; action: 'delete' | 'restore' } | null>(null);
  const [confirmationSubmitting, setConfirmationSubmitting] = useState(false);
  const [priceProduct, setPriceProduct] = useState<ProductRecord | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((type: 'success' | 'error', message: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ type, message });
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (role !== 'User' || !user?.userId) {
      setUserRights([]);
      setRightsError(false);
      setRightsLoading(false);
      return;
    }
    const controller = new AbortController();
    setRightsLoading(true);
    setRightsError(false);
    fetch(`/api/users/${user.userId}/rights`, { signal: controller.signal })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Failed to load permissions');
        setUserRights(Array.isArray(data.grantedRights) ? data.grantedRights : []);
        setRightsError(false);
      })
      .catch((caught: unknown) => {
        if (caught instanceof Error && caught.name === 'AbortError') return;
        setUserRights([]);
        setRightsError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setRightsLoading(false);
      });
    return () => controller.abort();
  }, [role, user?.userId]);

  const refreshCounts = useCallback(async () => {
    if (!isAdmin) {
      setCounts({ Active: products.length, Inactive: 0, All: products.length });
      return;
    }
    const responses = await Promise.all([
      fetch('/api/products?status=active', { headers: requestHeaders(role, user) }),
      fetch('/api/products?status=inactive', { headers: requestHeaders(role, user) }),
      fetch('/api/products?status=all', { headers: requestHeaders(role, user) }),
    ]);
    for (const response of responses) if (!response.ok) throw new Error(await readError(response));
    const [active, inactive, all] = await Promise.all(responses.map((response) => response.json()));
    setCounts({
      Active: Array.isArray(active.products) ? active.products.length : 0,
      Inactive: Array.isArray(inactive.products) ? inactive.products.length : 0,
      All: Array.isArray(all.products) ? all.products.length : 0,
    });
  }, [isAdmin, role, user, products.length]);

  const loadProducts = useCallback(async (signal?: AbortSignal) => {
    if (!hasLoadedProducts.current) setLoading(true);
    setError('');
    const params = new URLSearchParams();
    if (debouncedSearch) params.set('search', debouncedSearch);
    params.set('status', isAdmin ? statusFilter.toLowerCase() : 'active');
    try {
      const response = await fetch(`/api/products?${params.toString()}`, { headers: requestHeaders(role, user), signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to load products');
      if (!Array.isArray(data.products)) throw new Error('The product API returned an invalid response.');
      setProducts(data.products);
      if (isAdmin) await refreshCounts();
      else setCounts({ Active: data.products.length, Inactive: 0, All: data.products.length });
    } catch (caught: unknown) {
      if (caught instanceof Error && caught.name === 'AbortError') return;
      setProducts([]);
      setError(caught instanceof Error ? caught.message : 'Failed to load products');
    } finally {
      if (!signal?.aborted) {
        hasLoadedProducts.current = true;
        setLoading(false);
      }
    }
  }, [debouncedSearch, isAdmin, refreshCounts, role, statusFilter, user]);

  useEffect(() => {
    const controller = new AbortController();
    void loadProducts(controller.signal);
    return () => controller.abort();
  }, [loadProducts]);

  const openForm = (mode: 'add' | 'edit', product?: ProductRecord) => {
    setFormMode(mode);
    setSelected(product || null);
    setProdCode(product?.prodCode || '');
    setDescription(product?.description || '');
    setUnit(normalizeUnit(product?.unit));
    setFormErrors({});
  };
  const closeForm = () => {
    if (!submitting) {
      setFormMode(null);
      setSelected(null);
      setFormErrors({});
    }
  };

  const submitForm = async (event: React.FormEvent) => {
    event.preventDefault();
    const next: Record<string, string> = {};
    if (formMode === 'add' && !prodCode.trim()) next.prodCode = 'Product code is required.';
    if (formMode === 'add' && prodCode.trim().length > 5) next.prodCode = 'Product code must not exceed 5 characters.';
    if (!description.trim()) next.description = 'Description is required.';
    setFormErrors(next);
    if (Object.keys(next).length || submitting) return;
    setSubmitting(true);
    try {
      const editing = formMode === 'edit';
      const response = await fetch(editing ? `/api/products/${encodeURIComponent(selected?.prodCode || '')}` : '/api/products', {
        method: editing ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json', ...requestHeaders(role, user) },
        body: JSON.stringify({ prodCode: prodCode.trim(), description: description.trim(), unit }),
      });
      if (!response.ok) throw new Error(await readError(response));
      closeForm();
      await loadProducts();
      showToast('success', editing ? 'Product updated successfully.' : 'Product created successfully.');
    } catch (caught: unknown) {
      const message = caught instanceof Error ? caught.message : 'Unable to save product.';
      setFormErrors({ server: message });
      showToast('error', message);
    } finally {
      setSubmitting(false);
    }
  };

  const confirmMutation = async () => {
    if (!confirmation) return;
    setConfirmationSubmitting(true);
    try {
      const restore = confirmation.action === 'restore';
      const response = await fetch(
        restore
          ? `/api/products/${encodeURIComponent(confirmation.product.prodCode)}/restore`
          : `/api/products/${encodeURIComponent(confirmation.product.prodCode)}`,
        { method: restore ? 'PUT' : 'DELETE', headers: requestHeaders(role, user) }
      );
      if (!response.ok) throw new Error(await readError(response));
      await loadProducts();
      setConfirmation(null);
      showToast('success', restore ? 'Product restored successfully.' : 'Product deleted successfully.');
    } catch (caught: unknown) {
      showToast('error', caught instanceof Error ? caught.message : 'Unable to update product.');
    } finally {
      setConfirmationSubmitting(false);
    }
  };

  const canAdd = isAdmin || (role === 'User' && userRights.includes('product.add') && !rightsLoading && !rightsError);
  const canEdit = isAdmin || (role === 'User' && userRights.includes('product.edit') && !rightsLoading && !rightsError);
  const canDelete = isAdmin || (role === 'User' && userRights.includes('product.delete') && !rightsLoading && !rightsError);
  const canPrice = isAdmin || (role === 'User' && ['price.add', 'price.edit', 'price.delete'].some((right) => userRights.includes(right)) && !rightsLoading && !rightsError);
  const visibleCount = useMemo(() => `${products.length} product${products.length === 1 ? '' : 's'}`, [products.length]);

  return (
    <section className="product-management space-y-5" aria-labelledby="product-management-title">
      {toast && <div role="status" className={`fixed right-4 top-4 z-[70] rounded-lg border px-4 py-3 text-sm font-semibold shadow-lg ${toast.type === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'}`}>{toast.message}</div>}
      <div className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900 sm:flex-row sm:items-center sm:justify-between">
        <div><h1 id="product-management-title" className="text-xl font-bold text-slate-900 dark:text-slate-100">Product Management</h1><p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Manage product records and dynamic pricing.</p></div>
        {canAdd && <button type="button" onClick={() => openForm('add')} className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700"><Plus className="h-4 w-4" />Add Product</button>}
      </div>
      <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        {isAdmin && <div className="flex gap-1 border-b border-slate-200 dark:border-slate-800" role="tablist" aria-label="Product status">{(['Active', 'Inactive', 'All'] as const).map((status) => <button key={status} type="button" role="tab" aria-selected={statusFilter === status} onClick={() => setStatusFilter(status)} className={`px-3 py-2 text-sm font-semibold border-b-2 -mb-px ${statusFilter === status ? 'border-blue-600 text-blue-700 dark:text-blue-400' : 'border-transparent text-slate-500 dark:text-slate-400'}`}>{status}<span className={`ml-2 rounded-full px-2 py-0.5 text-xs ${status === 'Active' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300' : status === 'Inactive' ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300' : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'}`}>{counts[status]}</span></button>)}</div>}
        <div className="flex items-center justify-between gap-3"><div className="relative w-full sm:max-w-sm"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input type="search" aria-label="Search products" placeholder="Search products..." value={search} onChange={(event) => setSearch(event.target.value)} className="h-10 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100" /></div>{isAdmin && <span className="text-xs text-slate-500 dark:text-slate-400">{visibleCount}</span>}</div>
        {role === 'User' && rightsError && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">Product permissions could not be loaded. Restricted actions are unavailable.</p>}
        {role === 'User' && rightsLoading && <p role="status" className="text-sm text-slate-500">Loading product permissions…</p>}
        {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>}
        <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-left text-sm"><thead className="border-b bg-slate-50 text-xs font-semibold uppercase dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-300"><tr><th className="px-4 py-3">PROD CODE</th><th className="px-4 py-3">DESCRIPTION</th><th className="px-4 py-3">UNIT</th><th className="px-4 py-3">CURRENT PRICE</th>{isAdmin && <><th className="px-4 py-3">STATUS</th><th className="px-4 py-3">STAMP</th></>}</tr></thead><tbody className="divide-y">{loading ? <tr><td colSpan={isAdmin ? 6 : 4} className="px-4 py-10 text-center text-slate-500">Loading products…</td></tr> : products.length === 0 ? <tr><td colSpan={isAdmin ? 6 : 4} className="px-4 py-10 text-center text-slate-500">{error ? 'Products unavailable.' : search.trim() ? `No products found matching '${search.trim()}'. Clear search or add a new product.` : 'No products found.'}</td></tr> : products.map((product) => {
          const status = product.status || 'Active';
          return <tr key={product.prodCode} className={status === 'Inactive' ? 'bg-slate-100 dark:bg-slate-800/70' : ''}><td className="px-4 py-3 font-mono font-semibold text-slate-900 dark:text-slate-100"><div>{product.prodCode}</div><div className="mt-1 flex flex-wrap gap-2 font-sans">{canPrice && <button type="button" onClick={() => setPriceProduct(product)} className="h-7 rounded-md border border-blue-200 px-2 text-xs font-semibold text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:text-blue-300 dark:hover:bg-blue-950/50">Prices</button>}{canEdit && <button type="button" onClick={() => openForm('edit', product)} className="h-7 rounded-md border border-slate-200 px-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">Edit</button>}{status === 'Inactive' && isAdmin ? <button type="button" onClick={() => setConfirmation({ product, action: 'restore' })} className="h-7 rounded-md border border-emerald-200 px-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-300 dark:hover:bg-emerald-950/60">Restore</button> : canDelete && <button type="button" onClick={() => setConfirmation({ product, action: 'delete' })} className="h-7 rounded-md border border-rose-200 px-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-300 dark:hover:bg-rose-950/40">Delete</button>}</div></td><td className="px-4 py-3 font-medium">{product.description}</td><td className="px-4 py-3">{product.unit || '—'}</td><td className="px-4 py-3">{status === 'Inactive' || product.currentPrice == null ? '—' : `₱${Number(product.currentPrice).toFixed(2)}`}</td>{isAdmin && <><td className="px-4 py-3"><span className={status === 'Active' ? 'rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800' : 'rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-800'}>{status}</span></td><td className="px-4 py-3 text-xs text-slate-500">{product.stamp || '—'}</td></>}</tr>;
        })}</tbody></table></div>
      </div>
      {formMode && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" onMouseDown={(event) => event.currentTarget === event.target && closeForm()}><div role="dialog" aria-modal="true" className="w-full max-w-lg rounded-xl border bg-white shadow-xl"><div className="flex items-center justify-between border-b px-5 py-4"><h2 className="font-bold">{formMode === 'add' ? 'Add Product' : `Edit ${selected?.prodCode}`}</h2><button type="button" onClick={closeForm} aria-label="Close dialog"><X className="h-4 w-4" /></button></div><form onSubmit={submitForm}><div className="space-y-4 px-5 py-5">{formErrors.server && <p role="alert" className="text-sm text-rose-700">{formErrors.server}</p>}<div><label className="mb-1.5 block text-sm font-semibold">Product Code *</label><input value={prodCode} maxLength={formMode === 'add' ? 5 : 10} disabled={submitting} onChange={(event) => setProdCode(event.target.value)} className="h-10 w-full rounded-lg border px-3" />{formMode === 'add' && <p className="mt-1 text-xs text-slate-500">Product code is limited to 5 characters.</p>}{formErrors.prodCode && <p className="mt-1 text-xs text-rose-700">{formErrors.prodCode}</p>}</div><div><label className="mb-1.5 block text-sm font-semibold">Description *</label><input value={description} disabled={submitting} onChange={(event) => setDescription(event.target.value)} className="h-10 w-full rounded-lg border px-3" />{formErrors.description && <p className="mt-1 text-xs text-rose-700">{formErrors.description}</p>}</div><div><label className="mb-1.5 block text-sm font-semibold">Packaging Unit</label><select value={unit} disabled={submitting} onChange={(event) => setUnit(event.target.value)} className="h-10 w-full rounded-lg border px-3">{['pcs','can','pair','meter','box','kg','set','License','Service','User/Mo'].map((value) => <option key={value} value={value}>{value}</option>)}</select></div></div><div className="flex justify-end gap-2 border-t px-5 py-4"><button type="button" disabled={submitting} onClick={closeForm} className="h-10 rounded-lg border px-4 text-sm font-semibold">Cancel</button><button type="submit" disabled={submitting} className="h-10 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white">{submitting ? 'Saving…' : formMode === 'add' ? 'Add Product' : 'Save Changes'}</button></div></form></div></div>}
      {confirmation && <div className="fixed inset-0 z-[55] flex items-center justify-center bg-slate-950/50 p-4"><div role="alertdialog" aria-modal="true" className="w-full max-w-md rounded-xl border bg-white shadow-xl"><div className="px-5 py-5"><p className="text-sm">{confirmation.action === 'delete' ? 'Are you sure you want to delete this record? This action will deactivate the record.' : 'Are you sure you want to restore this record? It will become available again.'}</p></div><div className="flex justify-end gap-2 border-t px-5 py-4"><button type="button" disabled={confirmationSubmitting} onClick={() => setConfirmation(null)} className="h-10 rounded-lg border px-4 text-sm font-semibold">Cancel</button><button type="button" disabled={confirmationSubmitting} onClick={() => void confirmMutation()} className={`h-10 rounded-lg px-4 text-sm font-semibold text-white ${confirmation.action === 'delete' ? 'bg-rose-600' : 'bg-emerald-600'}`}>{confirmationSubmitting ? 'Saving…' : confirmation.action === 'delete' ? 'Delete' : 'Restore'}</button></div></div></div>}
      {priceProduct && <PriceHistoryModal product={priceProduct} role={role} user={user} onClose={() => setPriceProduct(null)} />}
    </section>
  );
}
