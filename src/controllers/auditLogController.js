'use strict';

const auditLogService = require('../services/auditLogService');

async function getAuditLogs(req, res, next) {
  try {
    const result = await auditLogService.listAuditLogs({
      requester: req.user,
      userId: req.query.userId,
      action: req.query.action,
      tableName: req.query.tableName,
      startDate: req.query.startDate,
      endDate: req.query.endDate,
      search: req.query.search,
      page: req.query.page,
      limit: req.query.limit,
    });
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getAuditLogs,
};
