'use strict';

const express = require('express');
const { getAuditLogs } = require('../controllers/auditLogController');
const { authenticate, requireRole } = require('../middleware/authMiddleware');

const router = express.Router();
router.use(authenticate);

// Superadmin Audit Log Viewer API (S4-DEV-08)
router.get('/audit-log', requireRole('Superadmin'), getAuditLogs);

module.exports = router;
