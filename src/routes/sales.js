'use strict';

const express = require('express');
const {
  getSales,
  createSale,
  getCustomerDropdown,
  getSalespersonDropdown,
  getSaleDetails,
  addSaleDetail,
  updateSaleDetail,
  deleteSaleDetail,
  getSalePayments,
  getTransactionBalance,
  deleteSale,
  restoreSale,
} = require('../controllers/salesController');
const { authenticate, requireRight, requireAdminOrSuperadmin } = require('../middleware/authMiddleware');

const router = express.Router();
router.use(authenticate);

// Sales Header Management API (S4-DEV-01)
router.get('/', getSales);
router.post('/', requireRight('sale.add'), createSale);
router.get('/dropdowns/customers', getCustomerDropdown);
router.get('/dropdowns/employees', getSalespersonDropdown);

// Sale Line Items API (S4-DEV-02)
router.get('/:transNo/details', requireRight('saledetail.view'), getSaleDetails);
router.post('/:transNo/details', requireRight('saledetail.add'), addSaleDetail);
router.put('/:transNo/details/:prodCode', requireRight('saledetail.edit'), updateSaleDetail);
router.delete('/:transNo/details/:prodCode', requireRight('saledetail.delete'), deleteSaleDetail);

// Sale Payments History API (S4-DEV-03)
router.get('/:transNo/payments', getSalePayments);

// Transaction Balance API (S4-DEV-06)
router.get('/:transNo/balance', getTransactionBalance);

// Sales Soft Delete & Admin Restore API (S4-DEV-07)
router.delete('/:transNo', requireRight('sale.delete'), deleteSale);
router.post('/:transNo/restore', requireAdminOrSuperadmin, restoreSale);
router.put('/:transNo/restore', requireAdminOrSuperadmin, restoreSale);

module.exports = router;
