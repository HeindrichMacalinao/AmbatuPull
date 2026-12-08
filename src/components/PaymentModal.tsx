"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import type { AppUser, RoleName } from "@/types/erp";

interface SaleRecord {
  transNo: string;
  status?: "Active" | "Inactive";
}

interface PaymentRecord {
  ORNo: string;
  payDate: string;
  amount: number;
  transNo: string;
  status?: "Active" | "Inactive";
  stamp?: string;
}

interface PaymentModalProps {
  sale: SaleRecord;
  role: RoleName;
  user: AppUser | null;
  onClose: () => void;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
  onRecorded: () => void;
}

function requestHeaders(role: RoleName, user: AppUser | null) {
  const headers: Record<string, string> = { "x-user-role": role };
  if (user?.email) headers["x-user-email"] = user.email;
  if (user?.userId) headers["x-user-id"] = String(user.userId);
  return headers;
}

function formatMoney(value: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(value);
}

export default function PaymentModal({
  sale,
  role,
  user,
  onClose,
  onSuccess,
  onError,
  onRecorded,
}: PaymentModalProps) {
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [totalAmount, setTotalAmount] = useState(0);
  const [totalPaid, setTotalPaid] = useState(0);
  const [remainingBalance, setRemainingBalance] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [ORNo, setORNo] = useState("");
  const [payDate, setPayDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [amount, setAmount] = useState("");
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  const loadPayments = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError("");
    try {
      const response = await fetch(
        `/api/sales/${encodeURIComponent(sale.transNo)}/payments`,
        { headers: requestHeaders(role, user), signal }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status})`);
      if (!Array.isArray(data.payments)) throw new Error("The payment API returned an invalid response.");
      setPayments(data.payments);
      setTotalAmount(Math.round(Number(data.totalAmount || 0) * 100) / 100);
      setTotalPaid(Math.round(Number(data.totalPaid || 0) * 100) / 100);
      setRemainingBalance(Math.round(Number(data.remainingBalance || 0) * 100) / 100);
    } catch (caught: unknown) {
      if (caught instanceof Error && caught.name === "AbortError") return;
      setLoadError(caught instanceof Error ? caught.message : "Failed to load payment information");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [role, sale.transNo, user]);

  useEffect(() => {
    const controller = new AbortController();
    void loadPayments(controller.signal);
    return () => controller.abort();
  }, [loadPayments]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose, submitting]);

  const enteredAmount = Number(amount);
  const enteredAmountValid =
    amount.trim() !== "" &&
    Number.isFinite(enteredAmount) &&
    enteredAmount > 0 &&
    Math.abs(enteredAmount * 100 - Math.round(enteredAmount * 100)) < 0.000001 &&
    enteredAmount <= remainingBalance;
  const projectedBalance = enteredAmountValid
    ? Math.round((remainingBalance - enteredAmount) * 100) / 100
    : remainingBalance;

  const paymentAmountCents = useMemo(
    () => (Number.isFinite(enteredAmount) ? Math.round(enteredAmount * 100) : 0),
    [enteredAmount]
  );

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const errors: Record<string, string> = {};
    const trimmedOR = ORNo.trim();

    if (!trimmedOR) errors.ORNo = "ORNo is required.";
    else if (trimmedOR.length > 10) errors.ORNo = "ORNo must not exceed 10 characters.";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(payDate)) errors.payDate = "Pay date must use YYYY-MM-DD.";
    if (!amount.trim()) errors.amount = "Payment amount is required.";
    else if (!Number.isFinite(enteredAmount) || enteredAmount <= 0) errors.amount = "Enter a positive payment amount.";
    else if (paymentAmountCents <= 0) errors.amount = "Enter a positive payment amount.";
    else if (Math.abs(enteredAmount * 100 - paymentAmountCents) > 0.000001) errors.amount = "Use no more than two decimal places.";
    else if (paymentAmountCents > Math.round(remainingBalance * 100)) errors.amount = "Payment amount cannot exceed the remaining balance.";

    setFormErrors(errors);
    if (Object.keys(errors).length || submitting) return;

    setSubmitting(true);
    try {
      const response = await fetch("/api/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...requestHeaders(role, user) },
        body: JSON.stringify({
          ORNo: trimmedOR,
          transNo: sale.transNo,
          payDate,
          amount: paymentAmountCents / 100,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status})`);

      await loadPayments();
      onRecorded();
      onSuccess(data.message || "Payment recorded successfully.");
      onClose();
    } catch (caught: unknown) {
      const message = caught instanceof Error ? caught.message : "Failed to record payment.";
      setFormErrors({ server: message });
      onError(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/50 p-4"
      role="presentation"
      onMouseDown={(event) => event.currentTarget === event.target && !submitting && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="payment-modal-title"
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900"
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-700">
          <div>
            <h2 id="payment-modal-title" className="text-base font-bold text-slate-900 dark:text-slate-100">
              Record Payment — {sale.transNo}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">Live payment balance</p>
          </div>
          <button type="button" onClick={onClose} disabled={submitting} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Close payment dialog">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 px-5 py-5 sm:grid-cols-3">
          <div className="rounded-lg border border-slate-200 px-4 py-3 dark:border-slate-700">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Transaction Total</p>
            <p className="mt-1 text-base font-bold">{loading ? "Loading…" : formatMoney(totalAmount)}</p>
          </div>
          <div className="rounded-lg border border-slate-200 px-4 py-3 dark:border-slate-700">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Paid to Date</p>
            <p className="mt-1 text-base font-bold">{loading ? "Loading…" : formatMoney(totalPaid)}</p>
          </div>
          <div className="rounded-lg border border-slate-200 px-4 py-3 dark:border-slate-700">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Remaining Balance</p>
            <p className="mt-1 text-base font-bold text-blue-700 dark:text-blue-400">{loading ? "Loading…" : formatMoney(remainingBalance)}</p>
          </div>
        </div>

        {loadError && <p role="alert" className="mx-5 mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{loadError}</p>}

        <form onSubmit={handleSubmit}>
          <div className="space-y-4 px-5 pb-5">
            {formErrors.server && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{formErrors.server}</p>}
            <div>
              <label htmlFor="payment-ORNo" className="mb-1.5 block text-sm font-semibold">ORNo <span className="text-rose-600">*</span></label>
              <input id="payment-ORNo" value={ORNo} maxLength={10} disabled={submitting || loading} onChange={(event) => setORNo(event.target.value)} className="h-10 w-full rounded-lg border border-slate-300 px-3 text-sm dark:border-slate-700 dark:bg-slate-900" />
              {formErrors.ORNo && <p className="mt-1 text-xs text-rose-700">{formErrors.ORNo}</p>}
            </div>
            <div>
              <label htmlFor="payment-payDate" className="mb-1.5 block text-sm font-semibold">Pay Date <span className="text-rose-600">*</span></label>
              <input id="payment-payDate" type="date" value={payDate} disabled={submitting || loading} onChange={(event) => setPayDate(event.target.value)} className="h-10 w-full rounded-lg border border-slate-300 px-3 text-sm dark:border-slate-700 dark:bg-slate-900" />
              {formErrors.payDate && <p className="mt-1 text-xs text-rose-700">{formErrors.payDate}</p>}
            </div>
            <div>
              <label htmlFor="payment-amount" className="mb-1.5 block text-sm font-semibold">Amount <span className="text-rose-600">*</span></label>
              <input id="payment-amount" type="number" min="0.01" max={remainingBalance} step="0.01" value={amount} disabled={submitting || loading} onChange={(event) => setAmount(event.target.value)} className="h-10 w-full rounded-lg border border-slate-300 px-3 text-sm dark:border-slate-700 dark:bg-slate-900" />
              {formErrors.amount && <p className="mt-1 text-xs text-rose-700">{formErrors.amount}</p>}
            </div>
            <div className="rounded-lg bg-slate-50 px-4 py-3 dark:bg-slate-800">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Projected Balance</p>
                  <p className="mt-1 text-lg font-bold">{loading ? "Loading…" : formatMoney(projectedBalance)}</p>
                </div>
                {amount.trim() && !enteredAmountValid && <p className="text-right text-xs font-semibold text-rose-700">Check the payment amount.</p>}
              </div>
            </div>
          </div>
          <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-4 dark:border-slate-700">
            <button type="button" onClick={onClose} disabled={submitting} className="h-10 rounded-lg border border-slate-300 px-4 text-sm font-semibold">Cancel</button>
            <button type="submit" disabled={submitting || loading || !!loadError || remainingBalance <= 0 || sale.status === "Inactive"} className="h-10 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60">
              {submitting ? "Recording…" : "Record Payment"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
