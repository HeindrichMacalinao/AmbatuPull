'use strict';

const salesService = require('../services/salesService');

async function getSales(req, res, next) {
  try {
    const result = await salesService.listSales({
      requester: req.user,
      search: req.query.search,
      status: req.query.status,
    });
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function createSale(req, res, next) {
  try {
    const sale = await salesService.createSale({
      data: req.body,
      requester: req.user,
    });
    res.status(201).json({
      message: 'Sale created successfully',
      sale,
      ...sale,
    });
  } catch (err) {
    next(err);
  }
}

async function getCustomerDropdown(req, res, next) {
  try {
    const result = await salesService.getActiveCustomerDropdown({ requester: req.user });
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function getSalespersonDropdown(req, res, next) {
  try {
    const result = await salesService.getActiveSalespersonDropdown({ requester: req.user });
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function getSaleDetails(req, res, next) {
  try {
    const result = await salesService.listSaleDetails({
      transNo: req.params.transNo,
      requester: req.user,
      status: req.query.status,
    });
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function addSaleDetail(req, res, next) {
  try {
    const detail = await salesService.addSaleDetail({
      transNo: req.params.transNo,
      data: req.body,
      requester: req.user,
    });
    res.status(201).json({
      message: 'Sale line item added successfully',
      detail,
      ...detail,
    });
  } catch (err) {
    next(err);
  }
}

async function updateSaleDetail(req, res, next) {
  try {
    const detail = await salesService.updateSaleDetail({
      transNo: req.params.transNo,
      prodCode: req.params.prodCode,
      data: req.body,
      requester: req.user,
    });
    res.status(200).json({
      message: 'Sale line item updated successfully',
      detail,
      ...detail,
    });
  } catch (err) {
    next(err);
  }
}

async function deleteSaleDetail(req, res, next) {
  try {
    const detail = await salesService.softDeleteSaleDetail({
      transNo: req.params.transNo,
      prodCode: req.params.prodCode,
      requester: req.user,
    });
    res.status(200).json({
      message: 'Sale line item deleted successfully',
      detail,
      ...detail,
    });
  } catch (err) {
    next(err);
  }
}

async function getSalePayments(req, res, next) {
  try {
    const result = await salesService.listSalePayments({
      transNo: req.params.transNo,
      requester: req.user,
      status: req.query.status,
    });
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function recordPayment(req, res, next) {
  try {
    const payment = await salesService.recordPayment({
      data: req.body,
      requester: req.user,
    });
    res.status(201).json({
      message: 'Payment recorded successfully',
      payment,
      ...payment,
    });
  } catch (err) {
    next(err);
  }
}

async function getTransactionBalance(req, res, next) {
  try {
    const result = await salesService.getTransactionBalance({
      transNo: req.params.transNo,
      requester: req.user,
    });
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function getCustomerBalance(req, res, next) {
  try {
    const result = await salesService.getCustomerBalance({
      custNo: req.params.custNo,
      requester: req.user,
    });
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function deleteSale(req, res, next) {
  try {
    const sale = await salesService.softDeleteSale({
      transNo: req.params.transNo,
      requester: req.user,
    });
    res.status(200).json({
      message: 'Sale deleted successfully',
      sale,
      ...sale,
    });
  } catch (err) {
    next(err);
  }
}

async function restoreSale(req, res, next) {
  try {
    const sale = await salesService.restoreSale({
      transNo: req.params.transNo,
      requester: req.user,
    });
    res.status(200).json({
      message: 'Sale restored successfully',
      sale,
      ...sale,
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getSales,
  createSale,
  getCustomerDropdown,
  getSalespersonDropdown,
  getSaleDetails,
  addSaleDetail,
  updateSaleDetail,
  deleteSaleDetail,
  getSalePayments,
  recordPayment,
  getTransactionBalance,
  getCustomerBalance,
  deleteSale,
  restoreSale,
};
