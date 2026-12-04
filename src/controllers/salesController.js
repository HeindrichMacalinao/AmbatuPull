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

module.exports = {
  getSales,
  createSale,
  getCustomerDropdown,
  getSalespersonDropdown,
};
