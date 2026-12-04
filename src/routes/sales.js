'use strict';

const express = require('express');
const {
  getSales,
  createSale,
  getCustomerDropdown,
  getSalespersonDropdown,
} = require('../controllers/salesController');
const { authenticate, requireRight } = require('../middleware/authMiddleware');

const router = express.Router();
router.use(authenticate);

// Sales Header Management API (S4-DEV-01)
router.get('/', getSales);
router.post('/', requireRight('sales.add'), createSale);
router.get('/dropdowns/customers', getCustomerDropdown);
router.get('/dropdowns/employees', getSalespersonDropdown);

module.exports = router;
