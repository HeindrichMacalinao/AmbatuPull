'use strict';

const dbPool = require('../db/pool');

function isValidDateString(val) {
  if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(val.trim())) return false;
  const d = new Date(`${val.trim()}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(val.trim());
}

/**
 * GET /api/admin/audit-log (Superadmin only) (§3.8, §2.3, §1.2, S4-DEV-08)
 */
async function listAuditLogs({
  requester,
  userId,
  action,
  tableName,
  startDate,
  endDate,
  search,
  page = 1,
  limit = 25,
} = {}) {
  if (!requester || !requester.role) {
    const err = new Error('Unauthorized: authentication required');
    err.status = 401;
    throw err;
  }

  if (requester.role !== 'Superadmin') {
    const err = new Error('Forbidden: Superadmin access required');
    err.status = 403;
    throw err;
  }

  const parsedPage = Number(page);
  const parsedLimit = Number(limit);
  const safePage = Number.isInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const safeLimit =
    Number.isInteger(parsedLimit) && parsedLimit > 0 && parsedLimit <= 100 ? parsedLimit : 25;
  const offset = (safePage - 1) * safeLimit;

  const start = typeof startDate === 'string' && startDate.trim() ? startDate.trim() : null;
  const end = typeof endDate === 'string' && endDate.trim() ? endDate.trim() : null;

  if (start && !isValidDateString(start)) {
    const err = new Error('Invalid startDate (expected YYYY-MM-DD)');
    err.status = 400;
    throw err;
  }
  if (end && !isValidDateString(end)) {
    const err = new Error('Invalid endDate (expected YYYY-MM-DD)');
    err.status = 400;
    throw err;
  }
  if (start && end && start > end) {
    const err = new Error('startDate must be less than or equal to endDate');
    err.status = 400;
    throw err;
  }

  const pool = dbPool.getPool();
  const whereClauses = [];
  const params = [];

  if (userId && typeof userId === 'string' && userId.trim()) {
    params.push(`%${userId.trim().toLowerCase()}%`);
    whereClauses.push(`LOWER(performedBy) LIKE $${params.length}`);
  }

  if (action && typeof action === 'string' && action.trim()) {
    const normalizedAction = action.trim().toUpperCase();
    const actionAliases = {
      CREATED: ['CREATED', 'INSERT'],
      EDITED: ['EDITED', 'UPDATE', 'RIGHTS_UPDATED', 'BLOCKED', 'UNBLOCKED'],
      DELETED: ['DELETED', 'DELETE'],
      RESTORED: ['RESTORED', 'RESTORE'],
    };
    const aliases = actionAliases[normalizedAction];
    if (aliases) {
      const placeholders = aliases.map((alias) => {
        params.push(alias);
        return `$${params.length}`;
      });
      whereClauses.push(`UPPER(action) IN (${placeholders.join(', ')})`);
    } else {
      params.push(normalizedAction);
      whereClauses.push(`UPPER(action) = $${params.length}`);
    }
  }

  if (tableName && typeof tableName === 'string' && tableName.trim()) {
    params.push(tableName.trim().toUpperCase());
    whereClauses.push(`UPPER(tableName) = $${params.length}`);
  }

  if (start) {
    params.push(start);
    whereClauses.push(`timestamp >= $${params.length}`);
  }

  if (end) {
    params.push(end);
    whereClauses.push(`timestamp < ($${params.length}::date + INTERVAL '1 day')`);
  }

  if (search && typeof search === 'string' && search.trim()) {
    params.push(`%${search.trim().toLowerCase()}%`);
    const idx = params.length;
    whereClauses.push(
      `(LOWER(performedBy) LIKE $${idx} OR LOWER(tableName) LIKE $${idx} OR LOWER(recordId) LIKE $${idx} OR LOWER(COALESCE(details, '')) LIKE $${idx})`
    );
  }

  const whereSql = whereClauses.length > 0 ? 'WHERE ' + whereClauses.join(' AND ') : '';

  const countRes = await pool.query(`SELECT COUNT(*) AS total FROM audit_log ${whereSql}`, params);
  const total = Number(countRes.rows[0]?.total ?? 0);

  const dataParams = [...params, safeLimit, offset];
  const { rows } = await pool.query(
    `SELECT id, performedBy, action, tableName, recordId, details, timestamp
     FROM audit_log
     ${whereSql}
     ORDER BY timestamp DESC, id DESC
     LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
    dataParams
  );

  const logs = rows.map((r) => ({
    id: r.id,
    performedBy: r.performedBy ?? r.performedby,
    action: r.action,
    tableName: r.tableName ?? r.tablename,
    recordId: r.recordId ?? r.recordid,
    details: r.details ?? null,
    timestamp: r.timestamp,
  }));

  return {
    logs,
    total,
    page: safePage,
    limit: safeLimit,
    totalPages: Math.max(1, Math.ceil(total / safeLimit)),
  };
}

module.exports = {
  listAuditLogs,
};
