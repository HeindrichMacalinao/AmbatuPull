'use client';

import { useEffect, useMemo, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import type { AppUser, RoleName } from '@/types/erp';

type ReportId =
  | 'top_customers'
  | 'product_master_list'
  | 'top_products'
  | 'active_employees'
  | 'all_employees'
  | 'employee_job_history'
  | 'top_sales';

type ReportRow = Record<string, unknown>;

type ReportColumn = {
  key: string;
  label: string;
};

type ReportsResponse = {
  rows?: ReportRow[];
  employees?: ReportRow[];
  reports?: ReportId[];
  defaultFrom?: string;
  defaultTo?: string;
  notice?: string;
  error?: string;
};

const REPORTS: { id: ReportId; label: string }[] = [
  { id: 'top_customers', label: 'Top Customers' },
  { id: 'product_master_list', label: 'Product Master List' },
  { id: 'top_products', label: 'Top Products' },
  { id: 'active_employees', label: 'Active Employees' },
  { id: 'all_employees', label: 'All Employees' },
  { id: 'employee_job_history', label: 'Employee Job History' },
  { id: 'top_sales', label: 'Top Sales' },
];

const COLUMNS: Record<ReportId, ReportColumn[]> = {
  top_customers: [
    { key: 'custNo', label: 'Customer ID' },
    { key: 'customerName', label: 'Customer' },
    { key: 'transactionCount', label: 'Transactions' },
    { key: 'salesAmount', label: 'Sales Amount' },
    { key: 'missingPriceLineCount', label: 'Unpriced Lines' },
  ],
  product_master_list: [
    { key: 'prodCode', label: 'Product ID' },
    { key: 'description', label: 'Product' },
    { key: 'unit', label: 'Unit' },
    { key: 'currentUnitPrice', label: 'Current Price' },
    { key: 'currentPriceEffDate', label: 'Price Effective' },
    { key: 'productStatus', label: 'Status' },
  ],
  top_products: [
    { key: 'prodCode', label: 'Product ID' },
    { key: 'description', label: 'Product' },
    { key: 'totalQuantity', label: 'Quantity Sold' },
    { key: 'salesAmount', label: 'Sales Amount' },
    { key: 'missingPriceLineCount', label: 'Unpriced Lines' },
  ],
  active_employees: [
    { key: 'empNo', label: 'Employee ID' },
    { key: 'lastName', label: 'Last Name' },
    { key: 'firstName', label: 'First Name' },
    { key: 'hireDate', label: 'Hire Date' },
    { key: 'status', label: 'Status' },
  ],
  all_employees: [
    { key: 'empNo', label: 'Employee ID' },
    { key: 'lastName', label: 'Last Name' },
    { key: 'firstName', label: 'First Name' },
    { key: 'hireDate', label: 'Hire Date' },
    { key: 'sepDate', label: 'Separation Date' },
    { key: 'status', label: 'Status' },
  ],
  employee_job_history: [
    { key: 'empNo', label: 'Employee ID' },
    { key: 'lastName', label: 'Last Name' },
    { key: 'firstName', label: 'First Name' },
    { key: 'jobDesc', label: 'Position' },
    { key: 'deptName', label: 'Department' },
    { key: 'effDate', label: 'Effective Date' },
    { key: 'salary', label: 'Salary' },
    { key: 'historyStatus', label: 'History Status' },
  ],
  top_sales: [
    { key: 'transNo', label: 'Sales ID' },
    { key: 'salesDate', label: 'Transaction Date' },
    { key: 'custNo', label: 'Customer ID' },
    { key: 'customerName', label: 'Customer' },
    { key: 'salesAmount', label: 'Sales Amount' },
    { key: 'totalLines', label: 'Lines' },
    { key: 'missingPriceCount', label: 'Unpriced Lines' },
  ],
};

const getTodayInManila = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

function formatCell(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean' || value === 0 || value === 1) {
    if (key === 'hasMissingPrice' || key === 'isUnassignedCustomer' || key === 'hasJobHistory') {
      return value ? 'Yes' : 'No';
    }
  }
  if (
    (key === 'salesAmount' || key === 'currentUnitPrice' || key === 'salary') &&
    (typeof value === 'number' || typeof value === 'string') &&
    value !== '' &&
    Number.isFinite(Number(value))
  ) {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
    }).format(Number(value));
  }
  return String(value);
}

interface ReportsManagementProps {
  role: RoleName;
  user: AppUser | null;
}

export default function ReportsManagement({ role, user }: ReportsManagementProps) {
  const today = useMemo(getTodayInManila, []);
  const [availableReports, setAvailableReports] = useState<ReportId[] | null>(null);
  const [activeReport, setActiveReport] = useState<ReportId | null>(null);
  const [rows, setRows] = useState<ReportRow[]>([]);
  const [employees, setEmployees] = useState<ReportRow[]>([]);
  const [selectedEmployee, setSelectedEmployee] = useState('');
  const [fromDate, setFromDate] = useState('2010-01-01');
  const [toDate, setToDate] = useState(today);
  const [topN, setTopN] = useState('10');
  const [appliedFilters, setAppliedFilters] = useState({
    from: '2010-01-01',
    to: today,
    topN: '10',
  });
  const [loadingReports, setLoadingReports] = useState(true);
  const [loadingData, setLoadingData] = useState(false);
  const [error, setError] = useState('');
  const [accessError, setAccessError] = useState('');
  const [serviceNotice, setServiceNotice] = useState('');
  const [rights, setRights] = useState<string[]>([]);
  const [rightsLoading, setRightsLoading] = useState(role === 'User');
  const [rightsError, setRightsError] = useState(false);

  useEffect(() => {
    if (role !== 'User' || !user?.userId) {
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
        if (!response.ok) throw new Error(data.error || 'Failed to load permissions');
        setRights(Array.isArray(data.grantedRights) ? data.grantedRights : []);
        setRightsLoading(false);
      })
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        setRights([]);
        setRightsError(true);
        setRightsLoading(false);
      });
    return () => controller.abort();
  }, [role, user?.userId]);

  const hasRight = (right: string) => rights.includes(right) || rights.includes('*');
  const isAdmin = role === 'Admin' || role === 'Superadmin';
  const canViewReports = isAdmin || (!rightsLoading && !rightsError && role === 'User' && rights.some((right) => right.startsWith('report.') || right === '*'));

  useEffect(() => {
    const controller = new AbortController();
    setLoadingReports(true);
    setAccessError('');
    fetch('/api/reports', {
      signal: controller.signal,
      cache: 'no-store',
    })
      .then(async (response) => {
        const data = (await response.json()) as ReportsResponse;
        if (!response.ok) throw new Error(data.error || 'Unable to load report permissions');
        return data;
      })
      .then((data) => {
        const reportIds = data.reports || [];
        setAvailableReports(reportIds);
        setActiveReport((current) =>
          current && reportIds.includes(current) ? current : reportIds[0] || null
        );
        setServiceNotice(data.notice || '');
        const { defaultFrom, defaultTo } = data;
        if (defaultFrom && defaultTo) {
          setFromDate(defaultFrom);
          setToDate(defaultTo);
          setAppliedFilters((current) => ({
            ...current,
            from: defaultFrom,
            to: defaultTo,
          }));
        }
      })
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        setAvailableReports([]);
        setAccessError(cause instanceof Error ? cause.message : 'Unable to load report permissions');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingReports(false);
      });

    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!activeReport || !availableReports?.includes(activeReport)) return;

    const controller = new AbortController();
    const params = new URLSearchParams({ report: activeReport });
    if (activeReport === 'top_customers' || activeReport === 'top_products' || activeReport === 'top_sales') {
      params.set('from', appliedFilters.from);
      params.set('to', appliedFilters.to);
      params.set('topN', appliedFilters.topN);
    }
    if (activeReport === 'employee_job_history' && selectedEmployee) {
      params.set('empNo', selectedEmployee);
    }

    setLoadingData(true);
    setError('');
    fetch(`/api/reports?${params.toString()}`, {
      signal: controller.signal,
      cache: 'no-store',
    })
      .then(async (response) => {
        const data = (await response.json()) as ReportsResponse;
        if (!response.ok) throw new Error(data.error || 'Unable to load report data');
        return data;
      })
      .then((data) => {
        const reportRows = data.rows || [];
        setRows(
          activeReport === 'employee_job_history'
            ? reportRows.filter((row) => row.hasJobHistory !== false && row.hasJobHistory !== 0)
            : reportRows
        );
        if (activeReport === 'employee_job_history' && data.employees) {
          setEmployees(data.employees);
        }
      })
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        setRows([]);
        setError(cause instanceof Error ? cause.message : 'Unable to load report data');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingData(false);
      });

    return () => controller.abort();
  }, [activeReport, appliedFilters, availableReports, selectedEmployee]);

  const reportTitle = REPORTS.find((report) => report.id === activeReport)?.label || 'Reports';
  const isTopReport =
    activeReport === 'top_customers' ||
    activeReport === 'top_products' ||
    activeReport === 'top_sales';
  const hasValidTopN = /^[1-9]\d{0,2}$/.test(topN) && Number(topN) <= 100;
  const hasValidRange = fromDate !== '' && toDate !== '' && fromDate <= toDate;
  const filterError = !hasValidRange
    ? 'Choose a valid date range. The From date must be on or before the To date.'
    : !hasValidTopN
      ? 'Top N must be a whole number from 1 to 100.'
      : '';
  const employeeLabel = (employee: ReportRow) =>
    `${String(employee.lastName || '')}, ${String(employee.firstName || '')} (${String(employee.empNo || '')})`;
  const reportRightById: Record<ReportId, string> = {
    top_customers: 'report.top_customers',
    product_master_list: 'report.product_master',
    top_products: 'report.top_products',
    active_employees: 'report.active_emp',
    all_employees: 'report.all_emp',
    employee_job_history: 'report.emp_job_history',
    top_sales: 'report.top_sales',
  };
  const canExportAndPrint =
    isAdmin ||
    (!rightsLoading &&
      !rightsError &&
      activeReport !== null &&
      hasRight(reportRightById[activeReport]) &&
      (activeReport !== 'employee_job_history' ||
        hasRight('jobhistory.view')));
  const activeColumns = activeReport
    ? COLUMNS[activeReport].filter(
        (column) =>
          activeReport !== 'employee_job_history' ||
          column.key !== 'deptName' ||
          rows.some((row) => Object.hasOwn(row, 'deptName'))
      )
    : [];

  return (
    <section className="reports-print-root space-y-5">
      <style jsx global>{`
        @media print {
          html,
          body {
            height: auto !important;
            min-height: 0 !important;
            overflow: visible !important;
          }
          body * {
            visibility: hidden !important;
          }
          .reports-print-root,
          .reports-print-root * {
            visibility: visible !important;
          }
          .reports-print-root {
            position: absolute !important;
            top: 0 !important;
            left: 0 !important;
            width: 100% !important;
            height: auto !important;
            min-height: 0 !important;
            overflow: visible !important;
            margin: 0 !important;
            padding: 0 !important;
            border: 0 !important;
            box-shadow: none !important;
            background: #fff !important;
            color: #111 !important;
          }
          .reports-no-print {
            display: none !important;
          }
          .reports-table-wrap {
            overflow: visible !important;
          }
          .reports-print-root table {
            width: 100% !important;
            border-collapse: collapse !important;
            font-size: 9pt !important;
            table-layout: auto !important;
            page-break-inside: auto !important;
          }
          .reports-print-root thead {
            display: table-header-group !important;
          }
          .reports-print-root tr {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
          .reports-print-root th,
          .reports-print-root td {
            border: 1px solid #999 !important;
            padding: 5px !important;
            color: #111 !important;
            white-space: normal !important;
          }
          @page {
            margin: 16mm;
          }
        }
      `}</style>

      <header className="reports-no-print bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 shadow-xs">
        <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100">
          Business Intelligence Reports
        </h2>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          Live reports from Hope, Inc. ERP records
        </p>
      </header>

      {role === 'User' && (rightsLoading || loadingReports) ? (
        <div role="status" aria-label="Loading reports" className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
          <div className="h-5 w-48 animate-pulse rounded bg-slate-100 motion-reduce:animate-none dark:bg-slate-800" />
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="h-12 animate-pulse rounded-lg bg-slate-100 motion-reduce:animate-none dark:bg-slate-800" />
            ))}
          </div>
        </div>
      ) : role === 'User' && !canViewReports ? (
        <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          You do not have permission to view reports.
        </div>
      ) : availableReports?.length ? (
        <>
          {serviceNotice && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800" role="status">
              {serviceNotice}
            </p>
          )}
          <nav aria-label="Report selection" className="reports-no-print flex flex-wrap gap-2">
            {REPORTS.filter((report) => availableReports.includes(report.id)).map((report) => (
              <button
                key={report.id}
                type="button"
                onClick={() => {
                  setActiveReport(report.id);
                  setSelectedEmployee('');
                }}
                aria-pressed={activeReport === report.id}
                className={`rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                  activeReport === report.id
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-blue-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
                }`}
              >
                {report.label}
              </button>
            ))}
          </nav>

          <article className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
            <div className="reports-no-print mb-5 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">{reportTitle}</h3>
                {isTopReport && (
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    {appliedFilters.from} through {appliedFilters.to} · Top {appliedFilters.topN}
                  </p>
                )}
              </div>
              <div className="flex gap-2">
                {canExportAndPrint && <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Printer className="h-4 w-4" />
                  Print
                </button>}
                {canExportAndPrint && <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700"
                >
                  <Download className="h-4 w-4" />
                  Save as PDF
                </button>}
              </div>
            </div>

            {isTopReport && (
              <div className="reports-no-print mb-5 flex flex-wrap items-end gap-3">
                <label className="flex flex-col gap-1 text-xs font-medium text-slate-600 dark:text-slate-300">
                  From
                  <input
                    type="date"
                    value={fromDate}
                    max={toDate || undefined}
                    onChange={(event) => setFromDate(event.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs font-medium text-slate-600 dark:text-slate-300">
                  To
                  <input
                    type="date"
                    value={toDate}
                    min={fromDate || undefined}
                    max={today}
                    onChange={(event) => setToDate(event.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs font-medium text-slate-600 dark:text-slate-300">
                  Top N (1–100)
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={100}
                    step={1}
                    value={topN}
                    onChange={(event) => setTopN(event.target.value)}
                    className="w-28 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </label>
                <button
                  type="button"
                  disabled={Boolean(filterError)}
                  onClick={() => setAppliedFilters({ from: fromDate, to: toDate, topN })}
                  className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-700 dark:hover:bg-slate-600"
                >
                  Apply Filters
                </button>
                {filterError && <p className="w-full text-xs text-red-600">{filterError}</p>}
              </div>
            )}

            {activeReport === 'employee_job_history' && (
              <label className="reports-no-print mb-5 flex max-w-md flex-col gap-1 text-xs font-medium text-slate-600 dark:text-slate-300">
                Employee
                <select
                  value={selectedEmployee}
                  onChange={(event) => setSelectedEmployee(event.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="">Select an employee</option>
                  {employees.map((employee) => (
                    <option key={String(employee.empNo)} value={String(employee.empNo)}>
                      {employeeLabel(employee)}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="mb-4 hidden print:block">
              <h1 className="text-xl font-bold">{reportTitle}</h1>
              {isTopReport && (
                <p className="mt-1 text-sm">
                  Date range: {appliedFilters.from} – {appliedFilters.to}; Top {appliedFilters.topN}
                </p>
              )}
              {activeReport === 'product_master_list' && <p className="mt-1 text-sm">Prices as of {today}</p>}
              {activeReport === 'employee_job_history' && selectedEmployee && (
                <p className="mt-1 text-sm">
                  Employee: {employeeLabel(
                    employees.find((employee) => employee.empNo === selectedEmployee) || {
                      empNo: selectedEmployee,
                    }
                  )}
                </p>
              )}
            </div>

            {loadingData ? (
              <div role="status" aria-label={`Loading ${reportTitle}`} className="space-y-3 py-2">
                <div className="h-8 animate-pulse rounded bg-slate-100 motion-reduce:animate-none dark:bg-slate-800" />
                {[0, 1, 2, 3, 4].map((row) => (
                  <div key={row} className="h-10 animate-pulse rounded bg-slate-50 motion-reduce:animate-none dark:bg-slate-800/60" />
                ))}
              </div>
            ) : error ? (
              <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700" role="alert">
                <p className="font-semibold">Unable to load report data</p>
                <p className="mt-1">{error}</p>
                <button
                  type="button"
                  onClick={() => setAppliedFilters((current) => ({ ...current }))}
                  className="mt-3 rounded-md border border-red-300 px-3 py-1.5 font-semibold hover:bg-red-100"
                >
                  Try again
                </button>
              </div>
            ) : activeReport === 'employee_job_history' && !selectedEmployee ? (
              <div className="py-10 text-center text-sm text-slate-500">
                Select an employee to view their job history.
              </div>
            ) : rows.length === 0 ? (
              <div className="py-10 text-center text-sm text-slate-500">
                {activeReport === 'employee_job_history'
                  ? 'No job history found for this employee.'
                  : 'No records found for this report.'}
              </div>
            ) : (
              <div>
                {isTopReport &&
                  rows.some(
                    (row) =>
                      Number(row.missingPriceLineCount || row.missingPriceCount || 0) > 0
                  ) && (
                    <p className="mb-3 text-xs text-amber-700 dark:text-amber-300">
                      Some historical prices are missing. Displayed sales amounts are partial known totals.
                    </p>
                  )}
                <div className="reports-table-wrap overflow-x-auto">
                  <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-700">
                      {activeColumns.map((column) => (
                          <th
                            key={column.key}
                            scope="col"
                            className="whitespace-nowrap px-3 py-3 font-semibold text-slate-600 dark:text-slate-300"
                          >
                            {column.label}
                          </th>
                        ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, index) => (
                      <tr
                        key={String(row.transNo || row.custNo || row.prodCode || row.empNo || row.jobCode || row.effDate || index)}
                        className="border-b border-slate-100 dark:border-slate-800"
                      >
                        {activeColumns.map((column) => (
                            <td key={column.key} className="px-3 py-3 text-slate-700 dark:text-slate-200">
                              {formatCell(column.key, row[column.key])}
                            </td>
                          ))}
                      </tr>
                    ))}
                  </tbody>
                  </table>
                </div>
              </div>
            )}
          </article>
        </>
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-sm text-slate-600 dark:text-slate-300">
          {accessError || 'You do not have permission to view any reports.'}
        </div>
      )}
    </section>
  );
}
