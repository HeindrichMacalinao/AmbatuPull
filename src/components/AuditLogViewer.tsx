'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Clock3, Filter, RefreshCw, Search, ShieldCheck, X } from 'lucide-react';

type AuditAction = 'CREATED' | 'EDITED' | 'DELETED' | 'RESTORED';

interface AuditLogRecord {
  id: number;
  timestamp: string;
  performedBy: string;
  action: string;
  tableName: string;
  recordId: string;
  details: unknown;
}

interface AuditUser {
  userId: number;
  name: string;
  email: string;
}

interface AuditResponse {
  logs: AuditLogRecord[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  users: AuditUser[];
  tableNames: string[];
  error?: string;
}

const ACTIONS: AuditAction[] = ['CREATED', 'EDITED', 'DELETED', 'RESTORED'];

function parseDetails(details: unknown): unknown {
  if (typeof details !== 'string') return details;
  if (!details.trim()) return null;
  try {
    return JSON.parse(details);
  } catch {
    return null;
  }
}

function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value || 'Unknown';
  return new Intl.DateTimeFormat('en-PH', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

function normalizeAction(action: string): AuditAction | 'OTHER' {
  const normalized = action.toUpperCase();
  if (normalized === 'INSERT' || normalized === 'CREATED') return 'CREATED';
  if (normalized === 'UPDATE' || normalized === 'EDITED' || normalized === 'RIGHTS_UPDATED' || normalized === 'BLOCKED' || normalized === 'UNBLOCKED') return 'EDITED';
  if (normalized === 'DELETE' || normalized === 'DELETED') return 'DELETED';
  if (normalized === 'RESTORE' || normalized === 'RESTORED') return 'RESTORED';
  return 'OTHER';
}

function actionBadge(action: string) {
  const normalized = normalizeAction(action);
  const styles: Record<AuditAction | 'OTHER', string> = {
    CREATED: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300',
    EDITED: 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900 dark:bg-blue-950/50 dark:text-blue-300',
    DELETED: 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300',
    RESTORED: 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300',
    OTHER: 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300',
  };
  return (
    <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-bold ${styles[normalized]}`}>
      {normalized}
    </span>
  );
}

export default function AuditLogViewer() {
  const [draft, setDraft] = useState({ userId: '', action: '', tableName: '', startDate: '', endDate: '', search: '' });
  const [applied, setApplied] = useState(draft);
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [users, setUsers] = useState<AuditUser[]>([]);
  const [tableNames, setTableNames] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const [selected, setSelected] = useState<AuditLogRecord | null>(null);
  const requestVersion = useRef(0);

  const fetchLogs = useCallback(async (showLoading = false) => {
    const version = ++requestVersion.current;
    if (showLoading) setLoading(true);
    setError('');

    const params = new URLSearchParams();
    if (applied.userId) params.set('userId', applied.userId);
    if (applied.action) params.set('action', applied.action);
    if (applied.tableName) params.set('tableName', applied.tableName);
    if (applied.startDate) params.set('startDate', applied.startDate);
    if (applied.endDate) params.set('endDate', applied.endDate);
    if (applied.search) params.set('search', applied.search);
    params.set('page', String(page));
    params.set('limit', '25');

    try {
      const response = await fetch(`/api/admin/audit-log?${params.toString()}`, { cache: 'no-store' });
      const data = (await response.json()) as AuditResponse;
      if (!response.ok) throw new Error(data.error || 'Failed to load audit logs');
      if (version !== requestVersion.current) return;

      setLogs(Array.from(new Map(data.logs.map((record) => [record.id, record])).values())
        .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()));
      setUsers(data.users || []);
      setTableNames(data.tableNames || []);
      setTotal(data.total);
      setTotalPages(data.totalPages);
    } catch (fetchError) {
      if (version !== requestVersion.current) return;
      setError(fetchError instanceof Error ? fetchError.message : 'Failed to load audit logs');
    } finally {
      if (version === requestVersion.current) setLoading(false);
    }
  }, [applied, page]);

  useEffect(() => {
    void fetchLogs(true);
  }, [fetchLogs]);

  useEffect(() => {
    const interval = window.setInterval(() => void fetchLogs(false), 10000);
    return () => window.clearInterval(interval);
  }, [fetchLogs]);

  const applyFilters = () => {
    if (draft.startDate && draft.endDate && draft.startDate > draft.endDate) {
      setError('The From date must be earlier than or equal to the To date.');
      return;
    }
    setError('');
    setPage(1);
    setApplied(draft);
  };

  const resetFilters = () => {
    const empty = { userId: '', action: '', tableName: '', startDate: '', endDate: '', search: '' };
    setDraft(empty);
    setApplied(empty);
    setPage(1);
  };

  const userLabel = (performedBy: string) => {
    const user = users.find((item) => item.email.toLowerCase() === performedBy.toLowerCase());
    return user ? `${user.name} · ${user.email}` : performedBy || '[DELETED OR SYSTEM USER]';
  };

  const selectedDetails = selected ? parseDetails(selected.details) : null;
  const selectedObject = selectedDetails && typeof selectedDetails === 'object' ? selectedDetails as Record<string, unknown> : null;
  const beforeValues = selectedObject?.before;
  const afterValues = selectedObject?.after;
  const hasDiff = beforeValues !== undefined || afterValues !== undefined;

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-900 dark:text-slate-100">
            <ShieldCheck className="h-5 w-5 text-blue-600" />
            Audit Log Viewer
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Superadmin-only append-only activity stream
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void fetchLogs(true)} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button type="button" onClick={() => setFilterOpen(true)} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-700">
            <Filter className="h-3.5 w-3.5" />
            Filters
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
          <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            {loading ? 'Loading audit records...' : `${total} audit record${total === 1 ? '' : 's'}`}
          </div>
          <div className="flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            Live stream
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left">
            <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
              <tr>
                <th className="px-4 py-3 font-bold">Timestamp</th>
                <th className="px-4 py-3 font-bold">User</th>
                <th className="px-4 py-3 font-bold">Action</th>
                <th className="px-4 py-3 font-bold">Target entity ID</th>
                <th className="px-4 py-3 text-right font-bold">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {!loading && logs.length === 0 && (
                <tr><td colSpan={5} className="px-4 py-12 text-center text-sm text-slate-500">No audit logs match the active filters.</td></tr>
              )}
              {logs.map((record) => (
                <tr key={record.id} className="text-xs text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800/40">
                  <td className="whitespace-nowrap px-4 py-3"><span className="inline-flex items-center gap-1.5"><Clock3 className="h-3.5 w-3.5 text-slate-400" />{formatTimestamp(record.timestamp)}</span></td>
                  <td className="max-w-[260px] px-4 py-3"><span className="block truncate" title={userLabel(record.performedBy)}>{userLabel(record.performedBy)}</span></td>
                  <td className="px-4 py-3">{actionBadge(record.action)}</td>
                  <td className="px-4 py-3"><code className="max-w-[180px] truncate rounded bg-slate-100 px-2 py-1 text-[11px] dark:bg-slate-800" title={record.recordId}>{record.recordId || '—'}</code></td>
                  <td className="px-4 py-3 text-right"><button type="button" onClick={() => setSelected(record)} className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">View Details</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 dark:border-slate-800">
          <span className="text-[11px] text-slate-500">Page {page} of {totalPages}</span>
          <div className="flex gap-2">
            <button type="button" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold disabled:opacity-40 dark:border-slate-700">Previous</button>
            <button type="button" disabled={page >= totalPages} onClick={() => setPage((value) => value + 1)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold disabled:opacity-40 dark:border-slate-700">Next</button>
          </div>
        </div>
      </div>

      {filterOpen && (
        <div className="fixed inset-0 z-[70] flex justify-end bg-slate-950/40" role="presentation" onMouseDown={(event) => event.currentTarget === event.target && setFilterOpen(false)}>
          <div role="dialog" aria-modal="true" aria-label="Audit log filters" className="h-full w-full max-w-sm overflow-y-auto border-l border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-700">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Filter audit logs</h3>
              <button type="button" onClick={() => setFilterOpen(false)} aria-label="Close filters" className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"><X className="h-4 w-4" /></button>
            </div>
            <div className="space-y-5 px-5 py-5">
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300">Search</span>
                <span className="relative block"><Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" /><input value={draft.search} onChange={(event) => setDraft((value) => ({ ...value, search: event.target.value }))} placeholder="User, entity, ID, or details" className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-3 text-xs dark:border-slate-700 dark:bg-slate-800" /></span>
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300">User</span>
                <select value={draft.userId} onChange={(event) => setDraft((value) => ({ ...value, userId: event.target.value }))} className="h-10 w-full rounded-lg border border-slate-300 px-3 text-xs dark:border-slate-700 dark:bg-slate-800"><option value="">All users</option>{users.map((user) => <option key={user.userId} value={user.email}>{user.name} — {user.email}</option>)}</select>
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300">Action</span>
                <select value={draft.action} onChange={(event) => setDraft((value) => ({ ...value, action: event.target.value }))} className="h-10 w-full rounded-lg border border-slate-300 px-3 text-xs dark:border-slate-700 dark:bg-slate-800"><option value="">All actions</option>{ACTIONS.map((action) => <option key={action} value={action}>{action}</option>)}</select>
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300">Entity / Table</span>
                <select value={draft.tableName} onChange={(event) => setDraft((value) => ({ ...value, tableName: event.target.value }))} className="h-10 w-full rounded-lg border border-slate-300 px-3 text-xs dark:border-slate-700 dark:bg-slate-800"><option value="">All entities</option>{tableNames.map((tableName) => <option key={tableName} value={tableName}>{tableName}</option>)}</select>
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label><span className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300">From</span><input type="date" value={draft.startDate} onChange={(event) => setDraft((value) => ({ ...value, startDate: event.target.value }))} className="h-10 w-full rounded-lg border border-slate-300 px-2 text-xs dark:border-slate-700 dark:bg-slate-800" /></label>
                <label><span className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300">To</span><input type="date" value={draft.endDate} onChange={(event) => setDraft((value) => ({ ...value, endDate: event.target.value }))} className="h-10 w-full rounded-lg border border-slate-300 px-2 text-xs dark:border-slate-700 dark:bg-slate-800" /></label>
              </div>
            </div>
            <div className="flex justify-between border-t border-slate-200 px-5 py-4 dark:border-slate-700">
              <button type="button" onClick={resetFilters} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200">Reset</button>
              <button type="button" onClick={() => { applyFilters(); setFilterOpen(false); }} className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700">Apply Filters</button>
            </div>
          </div>
        </div>
      )}

      {selected && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/50 p-4" role="presentation" onMouseDown={(event) => event.currentTarget === event.target && setSelected(null)}>
          <div role="dialog" aria-modal="true" aria-labelledby="audit-detail-title" className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-700">
              <h3 id="audit-detail-title" className="text-sm font-bold text-slate-900 dark:text-slate-100">Audit entry #{selected.id}</h3>
              <button type="button" onClick={() => setSelected(null)} aria-label="Close details" className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"><X className="h-4 w-4" /></button>
            </div>
            <div className="space-y-5 px-5 py-5">
              <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                <div><dt className="text-slate-500">Timestamp</dt><dd className="mt-1 font-semibold text-slate-800 dark:text-slate-200">{formatTimestamp(selected.timestamp)}</dd></div>
                <div><dt className="text-slate-500">User</dt><dd className="mt-1 font-semibold text-slate-800 dark:text-slate-200">{userLabel(selected.performedBy)}</dd></div>
                <div><dt className="text-slate-500">Action</dt><dd className="mt-1">{actionBadge(selected.action)}</dd></div>
                <div><dt className="text-slate-500">Entity / Table</dt><dd className="mt-1 font-semibold text-slate-800 dark:text-slate-200">{selected.tableName || 'Unknown'}</dd></div>
                <div className="sm:col-span-2"><dt className="text-slate-500">Target entity ID</dt><dd className="mt-1 break-all font-mono font-semibold text-slate-800 dark:text-slate-200">{selected.recordId || '—'}</dd></div>
              </dl>
              <div>
                <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">JSON change diff</h4>
                {hasDiff ? (
                  <div className="grid gap-3 md:grid-cols-2">
                    <div><div className="mb-1 text-[11px] font-semibold text-slate-500">Before</div><pre className="max-h-72 overflow-auto rounded-lg border border-slate-200 bg-slate-950 p-3 text-[11px] leading-relaxed text-slate-100 dark:border-slate-700">{JSON.stringify(beforeValues ?? null, null, 2)}</pre></div>
                    <div><div className="mb-1 text-[11px] font-semibold text-slate-500">After</div><pre className="max-h-72 overflow-auto rounded-lg border border-slate-200 bg-slate-950 p-3 text-[11px] leading-relaxed text-slate-100 dark:border-slate-700">{JSON.stringify(afterValues ?? null, null, 2)}</pre></div>
                  </div>
                ) : (
                  <p className="rounded-lg border border-slate-200 px-3 py-4 text-xs text-slate-500 dark:border-slate-700">No change details available for this audit entry.</p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
