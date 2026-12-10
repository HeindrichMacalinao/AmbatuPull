'use strict';

const express = require('express');
const {
  getProductMaster,
  getActiveEmployees,
  getAllEmployees,
  getEmployeeJobHistory,
} = require('../controllers/reportsController');
const { authenticate, requireRight } = require('../middleware/authMiddleware');

const router = express.Router();
router.use(authenticate);

// BI Reports Part 1 (S4-DEV-04)
router.get('/product-master', requireRight('report.product_master'), getProductMaster);
router.get('/active-employees', requireRight('report.active_emp'), getActiveEmployees);
router.get('/all-employees', requireRight('report.all_emp'), getAllEmployees);
router.get(
  '/employee-job-history/:empNo',
  requireRight('report.emp_job_history'),
  requireRight('jobhistory.view'),
  getEmployeeJobHistory
);

module.exports = router;
