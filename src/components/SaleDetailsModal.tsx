"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus, RefreshCw, X } from "lucide-react";
import type { AppUser, RoleName } from "@/types/erp";
import PaymentModal from "@/components/PaymentModal";

interface SaleRecord {
  transNo: string;
  salesDate: string;
  custNo: string;
  empNo: string;
  custName?: string | null;
  customerName?: string | null;
  employeeName?: string | null;
  employee?: string | null;
  total?: number | string;
  status?: "Active" | "Inactive";
  stamp?: string;
}

interface SaleDetailRecord {
  transNo: string;
  prodCode: string;
  description?: string | null;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  status?: "Active" | "Inactive";
  stamp?: string;
}

interface ProductRecord {
  prodCode: string;
  description: string;
  unit?: string | null;
  status?: "Active" | "Inactive";
}

interface PriceRecord {
  prodCode: string;
  effDate: string;
  unitPrice: number;
}

interface SaleDetailsModalProps {
  sale: SaleRecord;
  role: RoleName;
  user: AppUser | null;
  onClose: () => void;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
  onChanged?: () => void;
}

function requestHeaders(role: RoleName, user: AppUser | null) {
  const headers: Record<string, string> = { "x-user-role": role };
  if (user?.email) headers["x-user-email"] = user.email;
  if (user?.userId) headers["x-user-id"] = String(user.userId);
  return headers;
}

function formatDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return value || "—";
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "2-digit",
  }).format(date);
}

function formatMoney(value: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(value);
}

export default function SaleDetailsModal({
  sale,
  role,
  user,
  onClose,
  onSuccess,
  onError,
  onChanged,
}: SaleDetailsModalProps) {
  const isAdmin = role === "Admin" || role === "Superadmin";
  const [details, setDetails] = useState<SaleDetailRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [rights, setRights] = useState<string[]>([]);
  const [rightsError, setRightsError] = useState(false);

  const [addOpen, setAddOpen] = useState(false);
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [productsError, setProductsError] = useState("");
  const [selectedProdCode, setSelectedProdCode] = useState("");
  const [unitPrice, setUnitPrice] = useState<number | null>(null);
  const [quantity, setQuantity] = useState("");
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  const [editRecord, setEditRecord] = useState<SaleDetailRecord | null>(null);
  const [editQuantity, setEditQuantity] = useState("");
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [editError, setEditError] = useState("");
  const [deleteRecord, setDeleteRecord] = useState<SaleDetailRecord | null>(null);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [paymentSubmitting, setPaymentSubmitting] = useState(false);
  const [paymentSummary, setPaymentSummary] = useState({
    totalAmount: 0,
    totalPaid: 0,
    remainingBalance: 0,
  });
  const [paymentsLoading, setPaymentsLoading] = useState(true);
  const [paymentsError, setPaymentsError] = useState("");
  const priceRequestRef = useRef<AbortController | null>(null);

  const loadDetails = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(
        `/api/sales/${encodeURIComponent(sale.transNo)}/details`,
        { headers: requestHeaders(role, user), signal }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status})`);
      if (!Array.isArray(data.details)) {
        throw new Error("The sale details API returned an invalid response.");
      }
      setDetails(data.details);
    } catch (caught: unknown) {
      if (caught instanceof Error && caught.name === "AbortError") return;
      setDetails([]);
      setError(caught instanceof Error ? caught.message : "Failed to load sale details");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [role, sale.transNo, user]);

  useEffect(() => {
    const controller = new AbortController();
    void loadDetails(controller.signal);
    return () => controller.abort();
  }, [loadDetails]);

  const loadPayments = useCallback(async (signal?: AbortSignal) => {
    setPaymentsLoading(true);
    setPaymentsError("");
    try {
      const response = await fetch(
        `/api/sales/${encodeURIComponent(sale.transNo)}/payments`,
        { headers: requestHeaders(role, user), signal }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status})`);
      setPaymentSummary({
        totalAmount: Math.round(Number(data.totalAmount || 0) * 100) / 100,
        totalPaid: Math.round(Number(data.totalPaid || 0) * 100) / 100,
        remainingBalance: Math.round(Number(data.remainingBalance || 0) * 100) / 100,
      });
    } catch (caught: unknown) {
      if (caught instanceof Error && caught.name === "AbortError") return;
      setPaymentsError(caught instanceof Error ? caught.message : "Failed to load payment information");
    } finally {
      if (!signal?.aborted) setPaymentsLoading(false);
    }
  }, [role, sale.transNo, user]);

  useEffect(() => {
    const controller = new AbortController();
    void loadPayments(controller.signal);
    return () => controller.abort();
  }, [loadPayments]);

  useEffect(() => {
    if (role !== "User" || !user?.userId) {
      setRights([]);
      setRightsError(false);
      return;
    }
    const controller = new AbortController();
    fetch(`/api/users/${user.userId}/rights`, { signal: controller.signal })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Failed to load permissions");
        setRights(Array.isArray(data.grantedRights) ? data.grantedRights : []);
        setRightsError(false);
      })
      .catch((caught: unknown) => {
        if (caught instanceof Error && caught.name === "AbortError") return;
        setRights([]);
        setRightsError(true);
      });
    return () => controller.abort();
  }, [role, user?.userId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting && !editSubmitting && !deleteSubmitting && !paymentSubmitting) {
        if (paymentOpen) setPaymentOpen(false);
        else if (addOpen) setAddOpen(false);
        else if (editRecord) setEditRecord(null);
        else if (deleteRecord) setDeleteRecord(null);
        else onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [addOpen, deleteRecord, deleteSubmitting, editRecord, editSubmitting, onClose, paymentOpen, paymentSubmitting, submitting]);

  const canAdd = isAdmin || (!rightsError && (rights.includes("saledetail.add") || rights.includes("*")));
  const canEdit = isAdmin || (!rightsError && (rights.includes("saledetail.edit") || rights.includes("*")));
  const canDelete = isAdmin || (!rightsError && (rights.includes("saledetail.delete") || rights.includes("*")));
  const canRecordPayment = isAdmin || (!rightsError && (rights.includes("sale.add") || rights.includes("*")));

  const transactionTotal = useMemo(
    () => details.reduce((sum, detail) => {
      if (detail.status && detail.status !== "Active") return sum;
      const cents = Math.round(Number(detail.quantity) * Number(detail.unitPrice) * 100);
      return sum + cents;
    }, 0) / 100,
    [details]
  );

  const openAdd = useCallback(async () => {
    setAddOpen(true);
    setSelectedProdCode("");
    setUnitPrice(null);
    setQuantity("");
    setFormErrors({});
    setProductsError("");
    setProductsLoading(true);
    try {
      const response = await fetch("/api/products?status=active", {
        headers: requestHeaders(role, user),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status})`);
      if (!Array.isArray(data.products)) throw new Error("The products API returned an invalid response.");
      setProducts(data.products);
    } catch (caught: unknown) {
      setProducts([]);
      setProductsError(caught instanceof Error ? caught.message : "Failed to load products");
    } finally {
      setProductsLoading(false);
    }
  }, [role, user]);

  const selectProduct = async (prodCode: string) => {
    priceRequestRef.current?.abort();
    const controller = new AbortController();
    priceRequestRef.current = controller;
    setSelectedProdCode(prodCode);
    setUnitPrice(null);
    setFormErrors((current) => ({ ...current, product: "", server: "" }));
    if (!prodCode) return;
    try {
      const response = await fetch(
        `/api/products/${encodeURIComponent(prodCode)}/prices?status=Active`,
        { headers: requestHeaders(role, user), signal: controller.signal }
      );
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status})`);
      if (!Array.isArray(data.prices)) throw new Error("The price history API returned an invalid response.");
      const applicable = [...data.prices]
        .filter((price: PriceRecord) => price.effDate <= sale.salesDate)
        .sort((a: PriceRecord, b: PriceRecord) => b.effDate.localeCompare(a.effDate))[0];
      setUnitPrice(applicable ? Number(applicable.unitPrice) : null);
      if (!applicable) setFormErrors({ product: "No active historical price exists for this sale date." });
    } catch (caught: unknown) {
      if (caught instanceof Error && caught.name === "AbortError") return;
      setUnitPrice(null);
      setFormErrors({ server: caught instanceof Error ? caught.message : "Failed to load the historical unit price." });
    }
  };

  const parsedQuantity = Number(quantity);
  const lineTotal = unitPrice !== null && Number.isInteger(parsedQuantity) && parsedQuantity > 0
    ? Math.round(parsedQuantity * unitPrice * 100) / 100
    : 0;

  const submitLineItem = async (event: React.FormEvent) => {
    event.preventDefault();
    const next: Record<string, string> = {};
    if (!selectedProdCode) next.product = "Select a product.";
    if (!quantity.trim()) next.quantity = "Quantity is required.";
    else if (!Number.isInteger(parsedQuantity) || parsedQuantity <= 0) next.quantity = "Quantity must be a positive whole number.";
    if (unitPrice === null) next.product = "No applicable historical price is available for this product.";
    setFormErrors(next);
    if (Object.keys(next).length || submitting) return;

    setSubmitting(true);
    try {
      const response = await fetch(
        `/api/sales/${encodeURIComponent(sale.transNo)}/details`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", ...requestHeaders(role, user) },
          body: JSON.stringify({ prodCode: selectedProdCode, quantity: parsedQuantity }),
        }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status})`);
      setAddOpen(false);
      await loadDetails();
      await loadPayments();
      onChanged?.();
      onSuccess(data.message || "Sale line item added successfully.");
    } catch (caught: unknown) {
      const message = caught instanceof Error ? caught.message : "Failed to add sale line item.";
      setFormErrors({ server: message });
      onError(message);
    } finally {
      setSubmitting(false);
    }
  };

  const submitEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editRecord) return;
    const numericQuantity = Number(editQuantity);
    if (!Number.isInteger(numericQuantity) || numericQuantity <= 0) {
      setEditError("Quantity must be a positive whole number.");
      return;
    }
    setEditSubmitting(true);
    setEditError("");
    try {
      const response = await fetch(
        `/api/sales/${encodeURIComponent(sale.transNo)}/details/${encodeURIComponent(editRecord.prodCode)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json", ...requestHeaders(role, user) },
          body: JSON.stringify({ quantity: numericQuantity }),
        }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status})`);
      setEditRecord(null);
      await loadDetails();
      await loadPayments();
      onChanged?.();
      onSuccess(data.message || "Sale line item updated successfully.");
    } catch (caught: unknown) {
      const message = caught instanceof Error ? caught.message : "Failed to update sale line item.";
      setEditError(message);
      onError(message);
    } finally {
      setEditSubmitting(false);
    }
  };

  const deleteLineItem = async () => {
    if (!deleteRecord) return;
    setDeleteSubmitting(true);
    setDeleteError("");
    try {
      const response = await fetch(
        `/api/sales/${encodeURIComponent(sale.transNo)}/details/${encodeURIComponent(deleteRecord.prodCode)}`,
        { method: "DELETE", headers: requestHeaders(role, user) }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status})`);
      setDeleteRecord(null);
      await loadDetails();
      await loadPayments();
      onChanged?.();
      onSuccess(data.message || "Sale line item removed successfully.");
    } catch (caught: unknown) {
      const message = caught instanceof Error ? caught.message : "Failed to remove sale line item.";
      setDeleteError(message);
      onError(message);
    } finally {
      setDeleteSubmitting(false);
    }
  };

  const showActions = sale.status !== "Inactive" && (canEdit || canDelete);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="presentation" onMouseDown={(event) => event.currentTarget === event.target && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="sale-details-title" className="max-h-[92vh] w-full max-w-5xl overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-700">
          <div>
            <h2 id="sale-details-title" className="text-base font-bold text-slate-900 dark:text-slate-100">Sale Details — {sale.transNo}</h2>
            <p className="mt-0.5 text-xs text-slate-500">Historical line-item pricing and live transaction totals</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Close dialog"><X className="h-4 w-4" /></button>
        </div>

        <dl className="grid grid-cols-1 gap-4 px-5 py-5 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ["Transaction", sale.transNo],
            ["Sales Date", formatDate(sale.salesDate)],
            ["Customer", sale.custName || sale.customerName || sale.custNo],
            ["Employee", sale.employeeName || sale.employee || sale.empNo],
            ...(isAdmin ? [["Status", sale.status || "Active"]] : []),
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">{label}</dt>
              <dd className="mt-1 text-sm font-medium text-slate-800 dark:text-slate-100">{value}</dd>
            </div>
          ))}
        </dl>

        <div className="border-t border-slate-200 px-5 py-4 dark:border-slate-700">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Payment Balance</h3>
            {sale.status !== "Inactive" && canRecordPayment && (
              <button
                type="button"
                onClick={() => setPaymentOpen(true)}
                disabled={paymentsLoading || !!paymentsError}
                className="inline-flex h-9 items-center gap-2 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Plus className="h-3.5 w-3.5" /> Record Payment
              </button>
            )}
          </div>
          {paymentsError ? (
            <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{paymentsError}</p>
          ) : (
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {[
                ["Transaction Total", paymentSummary.totalAmount],
                ["Paid to Date", paymentSummary.totalPaid],
                ["Remaining Balance", paymentSummary.remainingBalance],
              ].map(([label, value]) => (
                <div key={String(label)} className="rounded-lg border border-slate-200 px-4 py-3 dark:border-slate-700">
                  <dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">{label}</dt>
                  <dd className="mt-1 text-base font-bold text-slate-900 dark:text-slate-100">
                    {paymentsLoading ? "Loading…" : formatMoney(Number(value))}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>

        <div className="border-t border-slate-200 px-5 py-4 dark:border-slate-700">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Line Items</h3>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => { void loadDetails(); void loadPayments(); }} disabled={loading || paymentsLoading} className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-600 disabled:opacity-60" aria-label="Refresh sale details">
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
              </button>
              {canAdd && sale.status !== "Inactive" && (
                <button type="button" onClick={() => void openAdd()} className="inline-flex h-9 items-center gap-2 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-700">
                  <Plus className="h-3.5 w-3.5" /> Add Line Item
                </button>
              )}
            </div>
          </div>

          {error && <p role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>}
          <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-bold uppercase text-slate-500 dark:border-slate-700 dark:bg-slate-800">
                <tr>
                  <th className="px-4 py-3">Product</th>
                  <th className="px-4 py-3 text-right">Qty</th>
                  <th className="px-4 py-3 text-right">Unit Price</th>
                  <th className="px-4 py-3 text-right">Line Total</th>
                  {showActions && <th className="px-4 py-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                {loading ? (
                  <tr><td colSpan={showActions ? 5 : 4} className="px-4 py-10 text-center text-slate-500">Loading line items…</td></tr>
                ) : details.length === 0 ? (
                  <tr><td colSpan={showActions ? 5 : 4} className="px-4 py-10 text-center text-slate-500">No line items found for this sale.</td></tr>
                ) : details.map((detail) => (
                  <tr key={detail.prodCode} className={detail.status === "Inactive" ? "bg-slate-100 dark:bg-slate-800/50" : ""}>
                    <td className="px-4 py-3"><div className="font-medium text-slate-800 dark:text-slate-100">{detail.description || detail.prodCode}</div><div className="text-xs text-slate-400">{detail.prodCode}</div></td>
                    <td className="px-4 py-3 text-right text-slate-700 dark:text-slate-200">{detail.quantity}</td>
                    <td className="px-4 py-3 text-right text-slate-700 dark:text-slate-200">{formatMoney(detail.unitPrice)}</td>
                    <td className="px-4 py-3 text-right font-semibold text-slate-900 dark:text-slate-100">{formatMoney(detail.lineTotal)}</td>
                    {showActions && (
                      <td className="px-4 py-3">
                        {sale.status !== "Inactive" && detail.status !== "Inactive" && <div className="flex justify-end gap-2">
                          {canEdit && <button type="button" onClick={() => { setEditRecord(detail); setEditQuantity(String(detail.quantity)); setEditError(""); }} className="h-8 rounded-md border px-2.5 text-xs font-semibold">Edit</button>}
                          {canDelete && <button type="button" onClick={() => { setDeleteError(""); setDeleteRecord(detail); }} className="h-8 rounded-md border border-rose-200 px-2.5 text-xs font-semibold text-rose-700">Delete</button>}
                        </div>}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
              {details.length > 0 && (
                <tfoot>
                  <tr className="border-t border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800/60">
                    <td colSpan={showActions ? 3 : 3} className="px-4 py-3 text-right text-sm font-bold">Transaction Total</td>
                    <td className="px-4 py-3 text-right text-sm font-bold text-slate-900 dark:text-slate-100">{formatMoney(transactionTotal)}</td>
                    {showActions && <td />}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>

        <div className="flex justify-end border-t border-slate-200 px-5 py-4 dark:border-slate-700">
          <button type="button" onClick={onClose} className="h-10 rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-700">Close</button>
        </div>
      </div>

      {addOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/50 p-4" onMouseDown={(event) => event.currentTarget === event.target && !submitting && setAddOpen(false)}>
          <div role="dialog" aria-modal="true" aria-labelledby="add-line-title" className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b px-5 py-4 dark:border-slate-700"><h3 id="add-line-title" className="text-base font-bold">Add Line Item</h3><button type="button" onClick={() => setAddOpen(false)} disabled={submitting} aria-label="Close add line item"><X className="h-4 w-4" /></button></div>
            <form onSubmit={submitLineItem}>
              <div className="space-y-4 px-5 py-5">
                {formErrors.server && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{formErrors.server}</p>}
                <div>
                  <label htmlFor="sale-product" className="mb-1.5 block text-sm font-semibold">Product <span className="text-rose-600">*</span></label>
                  <select id="sale-product" value={selectedProdCode} disabled={submitting || productsLoading} onChange={(event) => void selectProduct(event.target.value)} className="h-10 w-full rounded-lg border border-slate-300 px-3 text-sm">
                    <option value="">Select product</option>
                    {products.map((product) => <option key={product.prodCode} value={product.prodCode}>{product.description} ({product.prodCode})</option>)}
                  </select>
                  {formErrors.product && <p className="mt-1 text-xs text-rose-700">{formErrors.product}</p>}
                  {productsLoading && <p className="mt-1 text-xs text-slate-500">Loading products…</p>}
                  {productsError && <p role="alert" className="mt-1 text-xs text-rose-700">{productsError}</p>}
                </div>
                <div>
                  <label className="mb-1.5 block text-sm font-semibold">Unit Price</label>
                  <input value={unitPrice === null ? "Select a product" : formatMoney(unitPrice)} readOnly disabled className="h-10 w-full rounded-lg border border-slate-300 bg-slate-100 px-3 text-sm" />
                </div>
                <div>
                  <label htmlFor="sale-quantity" className="mb-1.5 block text-sm font-semibold">Quantity <span className="text-rose-600">*</span></label>
                  <input id="sale-quantity" type="number" min="1" step="1" value={quantity} disabled={submitting} onChange={(event) => setQuantity(event.target.value)} className="h-10 w-full rounded-lg border border-slate-300 px-3 text-sm" />
                  {formErrors.quantity && <p className="mt-1 text-xs text-rose-700">{formErrors.quantity}</p>}
                </div>
                <div className="rounded-lg bg-slate-50 px-4 py-3 dark:bg-slate-800">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Line Total</p>
                  <p className="mt-1 text-lg font-bold">{formatMoney(lineTotal)}</p>
                </div>
              </div>
              <div className="flex justify-end gap-2 border-t px-5 py-4 dark:border-slate-700">
                <button type="button" onClick={() => setAddOpen(false)} disabled={submitting} className="h-10 rounded-lg border px-4 text-sm font-semibold">Cancel</button>
                <button type="submit" disabled={submitting || productsLoading} className="h-10 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white disabled:opacity-60">{submitting ? "Adding…" : "Add Line Item"}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editRecord && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/50 p-4" onMouseDown={(event) => event.currentTarget === event.target && !editSubmitting && setEditRecord(null)}>
          <div role="dialog" aria-modal="true" className="w-full max-w-md rounded-xl border bg-white shadow-xl dark:bg-slate-900">
            <div className="flex items-center justify-between border-b px-5 py-4"><h3 className="font-bold">Edit Line Item</h3><button type="button" onClick={() => setEditRecord(null)} disabled={editSubmitting}><X className="h-4 w-4" /></button></div>
            <form onSubmit={submitEdit}>
              <div className="space-y-4 px-5 py-5">
                {editError && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{editError}</p>}
                <p className="text-sm text-slate-600">{editRecord.description || editRecord.prodCode} ({editRecord.prodCode})</p>
                <div><label htmlFor="edit-quantity" className="mb-1.5 block text-sm font-semibold">Quantity *</label><input id="edit-quantity" type="number" min="1" step="1" value={editQuantity} disabled={editSubmitting} onChange={(event) => setEditQuantity(event.target.value)} className="h-10 w-full rounded-lg border px-3 text-sm" /></div>
              </div>
              <div className="flex justify-end gap-2 border-t px-5 py-4"><button type="button" onClick={() => setEditRecord(null)} disabled={editSubmitting} className="h-10 rounded-lg border px-4 text-sm font-semibold">Cancel</button><button type="submit" disabled={editSubmitting} className="h-10 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white">{editSubmitting ? "Saving…" : "Save"}</button></div>
            </form>
          </div>
        </div>
      )}

      {deleteRecord && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/50 p-4">
          <div role="alertdialog" aria-modal="true" className="w-full max-w-md rounded-xl border bg-white shadow-xl dark:bg-slate-900">
            <div className="space-y-3 px-5 py-5">
              {deleteError && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{deleteError}</p>}
              <p className="text-sm">Remove <strong>{deleteRecord.description || deleteRecord.prodCode}</strong> from this sale?</p>
            </div>
            <div className="flex justify-end gap-2 border-t px-5 py-4"><button type="button" onClick={() => setDeleteRecord(null)} disabled={deleteSubmitting} className="h-10 rounded-lg border px-4 text-sm font-semibold">Cancel</button><button type="button" onClick={() => void deleteLineItem()} disabled={deleteSubmitting} className="h-10 rounded-lg bg-rose-600 px-4 text-sm font-semibold text-white">{deleteSubmitting ? "Removing…" : "Remove"}</button></div>
          </div>
        </div>
      )}

      {paymentOpen && (
        <PaymentModal
          sale={sale}
          role={role}
          user={user}
          onClose={() => setPaymentOpen(false)}
          onSuccess={(message) => onSuccess(message)}
          onError={(message) => onError(message)}
          onSubmittingChange={setPaymentSubmitting}
          onRecorded={() => {
            void loadDetails();
            void loadPayments();
          }}
        />
      )}
    </div>
  );
}
