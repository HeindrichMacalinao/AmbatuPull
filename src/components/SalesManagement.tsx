"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Eye,
  Plus,
  RefreshCw,
  Search,
  ShoppingCart,
  Trash2,
  X,
} from "lucide-react";
import type { AppUser, RoleName } from "@/types/erp";

type StatusFilter = "Active" | "Inactive" | "All";

interface SalesRecord {
  transNo: string;
  salesDate: string;
  custNo: string;
  empNo: string;
  custName?: string;
  employeeName?: string;
  customerName?: string;
  employee?: string;
  total?: number | string;
  status?: "Active" | "Inactive";
  stamp?: string;
}

interface CustomerOption {
  custNo: string;
  custName: string;
  status?: "Active" | "Inactive";
}

interface EmployeeOption {
  empNo: string;
  firstName: string | null;
  lastName: string | null;
  status?: "Active" | "Inactive";
}

interface SaleDetail {
  prodCode: string;
  prodName?: string;
  description?: string;
  quantity: number;
  unitPrice?: number | string;
  lineTotal?: number | string;
  status?: "Active" | "Inactive";
}

interface PaymentReceipt {
  ORNo: string;
  payDate: string;
  amount: number;
  transNo: string;
  custNo?: string | null;
  status?: "Active" | "Inactive";
}

interface SalesManagementProps {
  role: RoleName;
  user: AppUser | null;
  view?: "orders" | "receipts";
  onViewChange?: (view: "orders" | "receipts") => void;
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

function formatMoney(value: number | string | undefined) {
  if (value === undefined || value === null || value === "") return "—";
  const amount = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(amount)) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(amount);
}

function StatusTabs({
  value,
  counts,
  onChange,
}: {
  value: StatusFilter;
  counts: Record<StatusFilter, number>;
  onChange: (value: StatusFilter) => void;
}) {
  return (
    <div className="flex items-center gap-1 border-b border-slate-200 dark:border-slate-800" role="tablist" aria-label="Sales status">
      {(["Active", "Inactive", "All"] as const).map((status) => (
        <button
          key={status}
          type="button"
          role="tab"
          aria-selected={value === status}
          onClick={() => onChange(status)}
          className={`inline-flex items-center gap-2 px-3 py-2 text-sm font-semibold border-b-2 -mb-px transition ${
            value === status
              ? "border-blue-600 text-blue-700 dark:text-blue-400"
              : "border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
          }`}
        >
          {status}
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {counts[status]}
          </span>
        </button>
      ))}
    </div>
  );
}

function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="sales-modal-title"
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900"
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-700">
          <h2 id="sales-modal-title" className="text-base font-bold text-slate-900 dark:text-slate-100">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            aria-label="Close dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export default function SalesManagement({ role, user, view = "orders", onViewChange }: SalesManagementProps) {
  const isAdmin = role === "Admin" || role === "Superadmin";
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("Active");
  const [search, setSearch] = useState("");
  const [sales, setSales] = useState<SalesRecord[]>([]);
  const [salesCounts, setSalesCounts] = useState<Record<StatusFilter, number>>({
    Active: 0,
    Inactive: 0,
    All: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [newSaleOpen, setNewSaleOpen] = useState(false);
  const [editingSale, setEditingSale] = useState<SalesRecord | null>(null);
  const [detailsSale, setDetailsSale] = useState<SalesRecord | null>(null);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [lookupsLoading, setLookupsLoading] = useState(false);
  const [lookupsError, setLookupsError] = useState("");
  const [salesDate, setSalesDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [transactionNumber, setTransactionNumber] = useState("");
  const [transactionNumberLoading, setTransactionNumberLoading] = useState(false);
  const [custNo, setCustNo] = useState("");
  const [empNo, setEmpNo] = useState("");
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [toast, setToast] = useState<{ type: "success" | "error"; message: string } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [rights, setRights] = useState<string[]>([]);
  const [rightsLoading, setRightsLoading] = useState(role === "User");
  const [rightsError, setRightsError] = useState(false);
  const [confirmation, setConfirmation] = useState<SalesRecord | null>(null);
  const [confirmationSubmitting, setConfirmationSubmitting] = useState(false);
  const [saleDetails, setSaleDetails] = useState<SaleDetail[]>([]);
  const [saleDetailsLoading, setSaleDetailsLoading] = useState(false);
  const [saleDetailsError, setSaleDetailsError] = useState("");
  const [receipts, setReceipts] = useState<PaymentReceipt[]>([]);
  const [receiptsLoading, setReceiptsLoading] = useState(false);
  const [receiptsError, setReceiptsError] = useState("");

  const showToast = useCallback((type: "success" | "error", message: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ type, message });
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  useEffect(() => {
    if (role !== "User" || !user?.userId) {
      setRights([]);
      setRightsLoading(false);
      setRightsError(false);
      return;
    }
    const controller = new AbortController();
    setRightsLoading(true);
    setRightsError(false);
    fetch(`/api/users/${user.userId}/rights`, { signal: controller.signal })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Failed to load permissions");
        setRights(Array.isArray(data.grantedRights) ? data.grantedRights : []);
        setRightsLoading(false);
      })
      .catch((caught: unknown) => {
        if (caught instanceof Error && caught.name === "AbortError") return;
        setRights([]);
        setRightsError(true);
        setRightsLoading(false);
      });
    return () => controller.abort();
  }, [role, user?.userId]);

  const hasRight = (right: string) =>
    rights.includes(right) || rights.includes("*");
  const canAddSale =
    isAdmin ||
    (!rightsLoading &&
      !rightsError &&
      role === "User" &&
      hasRight("sale.add"));
  const canEditSale =
    isAdmin ||
    (!rightsLoading &&
      !rightsError &&
      role === "User" &&
      hasRight("sale.edit"));
  const canDeleteSale =
    isAdmin ||
    (!rightsLoading &&
      !rightsError &&
      role === "User" &&
      hasRight("sale.delete"));
  const canViewSaleDetails =
    isAdmin ||
    (!rightsLoading &&
      !rightsError &&
      role === "User" &&
      hasRight("saledetail.view"));
  const canAddSaleDetail =
    isAdmin ||
    (!rightsLoading &&
      !rightsError &&
      role === "User" &&
      hasRight("saledetail.add"));
  const canEditSaleDetail =
    isAdmin ||
    (!rightsLoading &&
      !rightsError &&
      role === "User" &&
      hasRight("saledetail.edit"));
  const canDeleteSaleDetail =
    isAdmin ||
    (!rightsLoading &&
      !rightsError &&
      role === "User" &&
      hasRight("saledetail.delete"));

  const loadSales = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    const params = new URLSearchParams();
    params.set("status", isAdmin ? statusFilter.toLowerCase() : "active");
    try {
      const response = await fetch(`/api/sales?${params.toString()}`, {
        headers: requestHeaders(role, user),
        signal,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status})`);
      const records = data.sales ?? data.records;
      if (!Array.isArray(records)) throw new Error("The sales API returned an invalid response.");
      setSales(records);
      if (data.counts) {
        setSalesCounts({
          Active: Number(data.counts.active) || 0,
          Inactive: Number(data.counts.inactive) || 0,
          All: Number(data.counts.all) || 0,
        });
      } else {
        setSalesCounts({ Active: records.length, Inactive: 0, All: records.length });
      }
    } catch (caught: unknown) {
      if (caught instanceof Error && caught.name === "AbortError") return;
      setSales([]);
      setError(caught instanceof Error ? caught.message : "Failed to load sales");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [isAdmin, role, statusFilter, user]);

  useEffect(() => {
    const controller = new AbortController();
    void loadSales(controller.signal);
    return () => controller.abort();
  }, [loadSales]);

  useEffect(() => {
    if (view !== "receipts") return;
    const controller = new AbortController();
    setReceiptsLoading(true);
    setReceiptsError("");
    fetch("/api/payments", { headers: requestHeaders(role, user), signal: controller.signal })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Failed to load receipts");
        if (!Array.isArray(data.payments)) throw new Error("The receipts API returned an invalid response.");
        setReceipts(data.payments);
      })
      .catch((caught: unknown) => {
        if (caught instanceof Error && caught.name === "AbortError") return;
        setReceipts([]);
        setReceiptsError(caught instanceof Error ? caught.message : "Failed to load receipts");
      })
      .finally(() => {
        if (!controller.signal.aborted) setReceiptsLoading(false);
      });
    return () => controller.abort();
  }, [role, user, view]);

  const loadSaleDetails = useCallback(async (transNo: string, signal?: AbortSignal) => {
    setSaleDetailsLoading(true);
    setSaleDetailsError("");
    try {
      const response = await fetch(`/api/sales/${encodeURIComponent(transNo)}/details`, {
        headers: requestHeaders(role, user),
        signal,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || data.message || "Failed to load sale details");
      const records = data.details ?? data.records;
      if (!Array.isArray(records)) throw new Error("The sale details API returned an invalid response.");
      setSaleDetails(records);
    } catch (caught: unknown) {
      if (caught instanceof Error && caught.name === "AbortError") return;
      setSaleDetails([]);
      setSaleDetailsError(caught instanceof Error ? caught.message : "Failed to load sale details");
    } finally {
      if (!signal?.aborted) setSaleDetailsLoading(false);
    }
  }, [role, user]);

  const openSaleDetails = (sale: SalesRecord) => {
    if (!canViewSaleDetails) return;
    setDetailsSale(sale);
    void loadSaleDetails(sale.transNo);
  };

  const closeSaleDetails = () => {
    setDetailsSale(null);
    setSaleDetails([]);
    setSaleDetailsError("");
  };

  const confirmDeleteSale = async () => {
    if (!confirmation || confirmationSubmitting || !canDeleteSale) return;
    setConfirmationSubmitting(true);
    try {
      const response = await fetch(`/api/sales/${encodeURIComponent(confirmation.transNo)}`, {
        method: "DELETE",
        headers: requestHeaders(role, user),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || data.message || "Failed to delete sale");
      setConfirmation(null);
      showToast("success", data.message || "Sale deleted successfully.");
      await loadSales();
    } catch (caught: unknown) {
      showToast("error", caught instanceof Error ? caught.message : "Failed to delete sale");
    } finally {
      setConfirmationSubmitting(false);
    }
  };

  const handleRestoreSale = async (sale: SalesRecord) => {
    if (role !== "Superadmin") return;
    try {
      const response = await fetch(`/api/sales/${encodeURIComponent(sale.transNo)}/restore`, {
        method: "POST",
        headers: requestHeaders(role, user),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "Failed to restore sale.");
      }
      showToast("success", `Sale ${sale.transNo} restored.`);
      await loadSales();
    } catch (caught: unknown) {
      showToast("error", caught instanceof Error ? caught.message : "Failed to restore sale.");
    }
  };

  const loadLookups = useCallback(async () => {
    setLookupsLoading(true);
    setLookupsError("");
    try {
      const headers = requestHeaders(role, user);
      const [customerResponse, employeeResponse] = await Promise.all([
        fetch("/api/customers?status=active", { headers }),
        fetch("/api/hr/employees?status=active", { headers }),
      ]);
      const [customerData, employeeData] = await Promise.all([
        customerResponse.json(),
        employeeResponse.json(),
      ]);
      if (!customerResponse.ok) throw new Error(customerData.error || "Failed to load customers");
      if (!employeeResponse.ok) throw new Error(employeeData.error || "Failed to load employees");
      if (!Array.isArray(customerData.customers)) throw new Error("The customers API returned an invalid response.");
      if (!Array.isArray(employeeData.employees)) throw new Error("The employees API returned an invalid response.");
      setCustomers(customerData.customers);
      setEmployees(employeeData.employees);
    } catch (caught: unknown) {
      setCustomers([]);
      setEmployees([]);
      setLookupsError(caught instanceof Error ? caught.message : "Failed to load form options");
    } finally {
      setLookupsLoading(false);
    }
  }, [role, user]);

  const openEditSale = (sale: SalesRecord) => {
    if (!canEditSale) return;
    setEditingSale(sale);
    setSalesDate(String(sale.salesDate).slice(0, 10));
    setCustNo(sale.custNo);
    setEmpNo(sale.empNo);
    setTransactionNumber(sale.transNo);
    setTransactionNumberLoading(false);
    setFormErrors({});
    setNewSaleOpen(true);
    void loadLookups();
  };

  const openNewSale = () => {
    setEditingSale(null);
    setSalesDate(new Date().toISOString().slice(0, 10));
    setCustNo("");
    setEmpNo("");
    setTransactionNumber("");
    setFormErrors({});
    setNewSaleOpen(true);
    setTransactionNumberLoading(true);
    fetch("/api/sales/next-number", {
      method: "POST",
      headers: requestHeaders(role, user),
    })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Failed to reserve transaction number");
        setTransactionNumber(data.transNo);
      })
      .catch((caught: unknown) => {
        const message = caught instanceof Error ? caught.message : "Failed to reserve transaction number";
        setFormErrors({ server: message });
      })
      .finally(() => setTransactionNumberLoading(false));
    void loadLookups();
  };

  const closeNewSale = () => {
    if (!submitting) setNewSaleOpen(false);
  };

  const submitNewSale = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;

    const nextErrors: Record<string, string> = {};
    if (!salesDate) nextErrors.salesDate = "Sales date is required.";
    if (!custNo) nextErrors.custNo = "Customer is required.";
    if (!empNo) nextErrors.empNo = "Employee is required.";
    setFormErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSubmitting(true);
    try {
      const url = editingSale ? `/api/sales/${encodeURIComponent(editingSale.transNo)}` : "/api/sales";
      const response = await fetch(url, {
        method: editingSale ? "PATCH" : "POST",
        headers: {
          "Content-Type": "application/json",
          ...requestHeaders(role, user),
        },
        body: JSON.stringify({ salesDate, custNo, empNo, transNo: transactionNumber }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status})`);

      setNewSaleOpen(false);
      setSalesDate(new Date().toISOString().slice(0, 10));
      setCustNo("");
      setEmpNo("");
      showToast("success", data.message || (editingSale ? "Sale updated successfully." : "Sale created successfully."));
      await loadSales();
    } catch (caught: unknown) {
      const message = caught instanceof Error ? caught.message : (editingSale ? "Failed to update sale" : "Failed to create sale");
      setFormErrors({ server: message });
      showToast("error", message);
    } finally {
      setSubmitting(false);
    }
  };

  const filteredSales = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return sales;
    return sales.filter((sale) => {
      const customer = sale.custName || sale.customerName || sale.custNo;
      const employee = sale.employeeName || sale.employee || sale.empNo;
      return [
        sale.transNo,
        sale.salesDate,
        sale.custNo,
        customer,
        sale.empNo,
        employee,
      ].some((value) => String(value || "").toLowerCase().includes(term));
    });
  }, [sales, search]);

  const inputClass = (hasError?: string) => `h-10 w-full rounded-lg border px-3 text-sm text-slate-900 focus:outline-none focus:ring-2 dark:bg-slate-800 dark:text-slate-100 ${
    hasError
      ? "border-rose-400 focus:border-rose-500 focus:ring-rose-500/20"
      : "border-slate-300 focus:border-blue-600 focus:ring-blue-500/20 dark:border-slate-700"
  } disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500`;

  if (view === "receipts") {
    return (
      <section className="space-y-5" aria-labelledby="receipts-title">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 id="receipts-title" className="text-lg font-bold text-slate-900 dark:text-slate-100">Total Receipts</h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">Payment records for sales transactions.</p>
            </div>
            <button type="button" onClick={() => onViewChange?.("orders")} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">Sales Orders</button>
          </div>
        </div>
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
          {receiptsError ? <p role="alert" className="p-5 text-sm text-rose-700 dark:text-rose-300">{receiptsError}</p> : (
            <table className="min-w-full divide-y divide-slate-200 text-sm dark:divide-slate-800">
              <thead className="bg-slate-50 dark:bg-slate-800/60"><tr>{["RECEIPT NO", "PAYMENT DATE", "TRANSACTION", "CUSTOMER", "AMOUNT", ...(isAdmin ? ["STATUS"] : [])].map((heading) => <th key={heading} className="whitespace-nowrap px-4 py-3 text-left text-xs font-bold uppercase text-slate-500 dark:text-slate-400">{heading}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {receiptsLoading ? <tr><td colSpan={isAdmin ? 6 : 5} className="px-4 py-8 text-center text-slate-500">Loading receipts…</td></tr> : receipts.length === 0 ? <tr><td colSpan={isAdmin ? 6 : 5} className="px-4 py-8 text-center text-slate-500">No receipts found.</td></tr> : receipts.map((receipt) => <tr key={receipt.ORNo} className={receipt.status === "Inactive" ? "bg-slate-100 dark:bg-slate-800/70" : ""}><td className="px-4 py-3 font-mono">{receipt.ORNo}</td><td className="px-4 py-3">{formatDate(receipt.payDate)}</td><td className="px-4 py-3 font-mono">{receipt.transNo}</td><td className="px-4 py-3">{receipt.custNo || "—"}</td><td className="px-4 py-3 font-semibold">{formatMoney(receipt.amount)}</td>{isAdmin && <td className="px-4 py-3">{receipt.status || "Active"}</td>}</tr>)}
              </tbody>
            </table>
          )}
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-5">
      {role === "User" && rightsLoading && (
        <p role="status" className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
          Loading sales permissions…
        </p>
      )}
      {role === "User" && rightsError && (
        <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          Sales permissions could not be loaded. Restricted actions are unavailable.
        </p>
      )}
      {toast && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-sm ${
            toast.type === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
              : "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
          }`}
        >
          {toast.message}
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-900 dark:text-slate-100 sm:text-lg">
              <ShoppingCart className="h-5 w-5 text-sky-600 dark:text-sky-400" />
              Sales Orders &amp; Distribution Ledger
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Transaction headers, customers, employees, and sales totals
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => onViewChange?.("receipts")} className="inline-flex h-10 items-center justify-center rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">Total Receipts</button>
            {canAddSale && (
              <button
                type="button"
                onClick={openNewSale}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                <Plus className="h-4 w-4" />
                New Sale
              </button>
            )}
          </div>
        </div>

        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          {isAdmin ? (
            <StatusTabs value={statusFilter} counts={salesCounts} onChange={setStatusFilter} />
          ) : (
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">Active Sales</div>
          )}
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1 sm:w-72 sm:flex-none">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search transaction, customer, or employee"
                className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
            <button
              type="button"
              onClick={() => void loadSales()}
              disabled={loading}
              className="inline-flex h-10 items-center justify-center rounded-lg border border-slate-300 px-3 text-slate-600 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              aria-label="Refresh sales"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div role="status" aria-label="Loading sales records" className="space-y-3 p-5">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="grid grid-cols-5 gap-3">
                {[0, 1, 2, 3, 4].map((column) => (
                  <div key={column} className="h-10 animate-pulse rounded-md bg-slate-100 motion-reduce:animate-none dark:bg-slate-800" />
                ))}
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="p-10 text-center">
            <p className="text-sm font-semibold text-rose-700 dark:text-rose-300">{error}</p>
            <button type="button" onClick={() => void loadSales()} className="mt-3 text-sm font-semibold text-blue-600 hover:underline">
              Try again
            </button>
          </div>
        ) : sales.length === 0 ? (
          <div className="p-10 text-center">
            <ShoppingCart className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
            <p className="mt-2 text-sm font-semibold text-slate-700 dark:text-slate-200">No sales records found</p>
            <p className="mt-1 text-xs text-slate-500">No records are available for the selected role and status.</p>
          </div>
        ) : filteredSales.length === 0 ? (
          <div className="p-10 text-center">
            <Search className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
            <p className="mt-2 text-sm font-semibold text-slate-700 dark:text-slate-200">No matching sales</p>
            <p className="mt-1 text-xs text-slate-500">Try a transaction number, customer, or employee search.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm dark:divide-slate-800">
              <thead className="bg-slate-50 dark:bg-slate-800/60">
                <tr>
                  {["TRANS NO", "SALES DATE", "CUSTOMER", "EMPLOYEE", "TOTAL", ...(isAdmin ? ["STATUS", "STAMP"] : []), "ACTIONS"].map((heading) => (
                    <th key={heading} scope="col" className="whitespace-nowrap px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredSales.map((sale) => {
                  const inactive = (sale.status || "Active") === "Inactive";
                  return (
                    <tr key={sale.transNo} className={inactive ? "bg-rose-50/50 dark:bg-rose-950/20" : "hover:bg-slate-50/70 dark:hover:bg-slate-800/40"}>
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-xs font-bold text-slate-900 dark:text-slate-100">{sale.transNo}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-slate-600 dark:text-slate-300">{formatDate(sale.salesDate)}</td>
                      <td className="px-4 py-3 text-slate-700 dark:text-slate-200">
                        <div className="font-medium">{sale.custName || sale.customerName || sale.custNo}</div>
                        {sale.custName && <div className="text-xs text-slate-400">{sale.custNo}</div>}
                      </td>
                      <td className="px-4 py-3 text-slate-700 dark:text-slate-200">
                        <div className="font-medium">{sale.employeeName || sale.employee || sale.empNo}</div>
                        {sale.employeeName && <div className="text-xs text-slate-400">{sale.empNo}</div>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 font-semibold text-slate-900 dark:text-slate-100">{formatMoney(sale.total)}</td>
                      {isAdmin && (
                        <>
                          <td className="px-4 py-3">
                            <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${
                              inactive
                                ? "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
                                : "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                            }`}>
                              {sale.status || "Active"}
                            </span>
                          </td>
                          <td className="max-w-[220px] px-4 py-3 text-xs text-slate-500">{sale.stamp || "—"}</td>
                        </>
                      )}
                      <td className="whitespace-nowrap px-4 py-3">
                        <div className="flex items-center justify-end gap-1">
                          {canViewSaleDetails && (
                            <button type="button" onClick={() => openSaleDetails(sale)} className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-400 dark:hover:bg-blue-950/40">
                              <Eye className="h-3.5 w-3.5" />
                              Details
                            </button>
                          )}
                          {canEditSale && sale.status !== "Inactive" && (
                            <button
                              type="button"
                              onClick={() => openEditSale(sale)}
                              className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-slate-200 dark:hover:bg-slate-800"
                              aria-label={`Edit sale ${sale.transNo}`}
                            >
                              Edit
                            </button>
                          )}
                          {canDeleteSale && sale.status !== "Inactive" && (
                            <button
                              type="button"
                              onClick={() => setConfirmation(sale)}
                              className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:text-rose-300 dark:hover:bg-rose-950/40"
                              aria-label={`Delete sale ${sale.transNo}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Delete
                            </button>
                          )}
                          {role === "Superadmin" && sale.status === "Inactive" && (
                            <button
                              type="button"
                              onClick={() => void handleRestoreSale(sale)}
                              className="inline-flex items-center gap-1 rounded-md border border-emerald-200 px-2 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-300 dark:hover:bg-emerald-950/60"
                              aria-label={`Restore sale ${sale.transNo}`}
                            >
                              Restore
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {newSaleOpen && (
        <Modal title={editingSale ? `Edit Sale ${editingSale.transNo}` : "New Sale"} onClose={closeNewSale}>
          <form onSubmit={submitNewSale}>
            <div className="space-y-4 px-5 py-5">
              {formErrors.server && (
                <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
                  {formErrors.server}
                </p>
              )}
              <div>
                <label htmlFor="transNo" className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">
                  Transaction Number
                </label>
                <input id="transNo" value={editingSale ? editingSale.transNo : transactionNumberLoading ? "Reserving..." : transactionNumber || "Unavailable"} readOnly disabled className={inputClass()} />
                <p className="mt-1 text-xs text-slate-500">{editingSale ? "Changing the sales date reprices the line items." : "Transaction number reserved when this form opens."}</p>
              </div>
              <div>
                <label htmlFor="salesDate" className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">
                  Sales Date <span className="text-rose-600">*</span>
                </label>
                <input id="salesDate" type="date" value={salesDate} onChange={(event) => setSalesDate(event.target.value)} disabled={submitting} className={inputClass(formErrors.salesDate)} />
                {formErrors.salesDate && <p className="mt-1 text-xs text-rose-700">{formErrors.salesDate}</p>}
              </div>
              <div>
                <label htmlFor="custNo" className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">
                  Customer <span className="text-rose-600">*</span>
                </label>
                <select id="custNo" value={custNo} onChange={(event) => setCustNo(event.target.value)} disabled={submitting || lookupsLoading} className={inputClass(formErrors.custNo)}>
                  <option value="">Select customer</option>
                  {editingSale && !customers.some((customer) => customer.custNo === editingSale.custNo) && (
                    <option value={editingSale.custNo}>{editingSale.custName || editingSale.custNo} ({editingSale.custNo})</option>
                  )}
                  {customers.map((customer) => (
                    <option key={customer.custNo} value={customer.custNo}>
                      {customer.custName} ({customer.custNo})
                    </option>
                  ))}
                </select>
                {formErrors.custNo && <p className="mt-1 text-xs text-rose-700">{formErrors.custNo}</p>}
              </div>
              <div>
                <label htmlFor="empNo" className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">
                  Employee <span className="text-rose-600">*</span>
                </label>
                <select id="empNo" value={empNo} onChange={(event) => setEmpNo(event.target.value)} disabled={submitting || lookupsLoading} className={inputClass(formErrors.empNo)}>
                  <option value="">Select employee</option>
                  {editingSale && !employees.some((employee) => employee.empNo === editingSale.empNo) && (
                    <option value={editingSale.empNo}>{editingSale.employeeName || editingSale.empNo} ({editingSale.empNo})</option>
                  )}
                  {employees.map((employee) => (
                    <option key={employee.empNo} value={employee.empNo}>
                      {[employee.firstName, employee.lastName].filter(Boolean).join(" ")} ({employee.empNo})
                    </option>
                  ))}
                </select>
                {formErrors.empNo && <p className="mt-1 text-xs text-rose-700">{formErrors.empNo}</p>}
              </div>
              {lookupsLoading && <p className="text-xs text-slate-500">Loading customers and employees...</p>}
              {lookupsError && <p role="alert" className="text-xs text-rose-700">{lookupsError}</p>}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-4 dark:border-slate-700">
              <button type="button" onClick={closeNewSale} disabled={submitting} className="h-10 rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">
                Cancel
              </button>
              <button type="submit" disabled={submitting || lookupsLoading || transactionNumberLoading || !transactionNumber} className="h-10 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60">
                {editingSale ? (submitting ? "Saving..." : "Save Changes") : submitting ? "Creating..." : "Create Sale"}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {detailsSale && (
        <Modal title={`Sale ${detailsSale.transNo}`} onClose={closeSaleDetails}>
          <dl className="grid grid-cols-1 gap-4 px-5 py-5 sm:grid-cols-2">
            {[
              ["Transaction", detailsSale.transNo],
              ["Sales Date", formatDate(detailsSale.salesDate)],
              ["Customer", detailsSale.custName || detailsSale.customerName || detailsSale.custNo],
              ["Employee", detailsSale.employeeName || detailsSale.employee || detailsSale.empNo],
              ["Total", formatMoney(detailsSale.total)],
              ...(isAdmin ? [["Status", detailsSale.status || "Active"], ["Stamp", detailsSale.stamp || "—"]] : []),
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">{label}</dt>
                <dd className="mt-1 text-sm font-medium text-slate-800 dark:text-slate-100">{value}</dd>
              </div>
            ))}
          </dl>
          {canViewSaleDetails && (
            <div className="border-t border-slate-200 px-5 py-4 dark:border-slate-700">
              <h3 className="mb-3 text-sm font-bold text-slate-900 dark:text-slate-100">Sale Details</h3>
              {saleDetailsLoading ? (
                <div role="status" aria-label="Loading sale details" className="space-y-2">
                  {[0, 1, 2].map((row) => (
                    <div key={row} className="h-10 animate-pulse rounded-md bg-slate-100 motion-reduce:animate-none dark:bg-slate-800" />
                  ))}
                </div>
              ) : saleDetailsError ? (
                <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
                  <p>{saleDetailsError}</p>
                  <button type="button" onClick={() => void loadSaleDetails(detailsSale.transNo)} className="mt-2 font-semibold underline">
                    Try again
                  </button>
                </div>
              ) : saleDetails.length === 0 ? (
                <p className="rounded-lg border border-dashed border-slate-300 p-4 text-center text-sm text-slate-500 dark:border-slate-700">
                  No sale details available.
                </p>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700">
                  <table className="min-w-full text-sm">
                    <thead className="bg-slate-50 dark:bg-slate-800/60">
                      <tr>
                        {["Product", "Quantity", "Unit Price", "Line Total"].map((heading) => (
                          <th key={heading} className="px-3 py-2 text-left text-xs font-bold uppercase text-slate-500">{heading}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {saleDetails.map((detail) => (
                        <tr key={detail.prodCode}>
                          <td className="px-3 py-2 text-slate-700 dark:text-slate-200">{detail.prodName || detail.description || detail.prodCode}</td>
                          <td className="px-3 py-2 text-slate-700 dark:text-slate-200">{detail.quantity}</td>
                          <td className="px-3 py-2 text-slate-700 dark:text-slate-200">{formatMoney(detail.unitPrice)}</td>
                          <td className="px-3 py-2 text-slate-700 dark:text-slate-200">{formatMoney(detail.lineTotal)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {(canAddSaleDetail || canEditSaleDetail || canDeleteSaleDetail) && (
                <p className="mt-3 text-xs text-slate-500">
                  Sale detail controls are available only within the permission granted by the existing backend.
                </p>
              )}
            </div>
          )}
          <div className="flex justify-end border-t border-slate-200 px-5 py-4 dark:border-slate-700">
            <button type="button" onClick={closeSaleDetails} className="h-10 rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">
              Close
            </button>
          </div>
        </Modal>
      )}

      {confirmation && (
        <Modal title="Delete Sale" onClose={() => !confirmationSubmitting && setConfirmation(null)}>
          <div className="px-5 py-5">
            <p className="text-sm text-slate-700 dark:text-slate-200">
              Soft-delete sale <strong>{confirmation.transNo}</strong>? It will be marked inactive and will no longer be available as an active sale.
            </p>
          </div>
          <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-4 dark:border-slate-700">
            <button type="button" onClick={() => setConfirmation(null)} disabled={confirmationSubmitting} className="h-10 rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">
              Cancel
            </button>
            <button type="button" onClick={() => void confirmDeleteSale()} disabled={confirmationSubmitting} className="h-10 rounded-lg bg-rose-600 px-4 text-sm font-semibold text-white hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-60">
              {confirmationSubmitting ? "Deleting…" : "Delete Sale"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
