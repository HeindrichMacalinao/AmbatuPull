'use strict';

const reportsService = require('../services/reportsService');

async function getProductMaster(req, res, next) {
  try {
    const result = await reportsService.getProductMasterReport({ requester: req.user });
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function getActiveEmployees(req, res, next) {
  try {
    const result = await reportsService.getActiveEmployeesReport({ requester: req.user });
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function getAllEmployees(req, res, next) {
  try {
    const result = await reportsService.getAllEmployeesReport({ requester: req.user });
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function getEmployeeJobHistory(req, res, next) {
  try {
    const result = await reportsService.getEmployeeJobHistoryReport({
      empNo: req.params.empNo,
      requester: req.user,
    });
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function getTopCustomers(req, res, next) {
  try {
    const result = await reportsService.getTopCustomersReport({
      requester: req.user,
      fromDate: req.query.fromDate,
      toDate: req.query.toDate,
      topN: req.query.topN,
    });
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function getTopProducts(req, res, next) {
  try {
    const result = await reportsService.getTopProductsReport({
      requester: req.user,
      fromDate: req.query.fromDate,
      toDate: req.query.toDate,
      topN: req.query.topN,
    });
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function getTopSales(req, res, next) {
  try {
    const result = await reportsService.getTopSalesReport({
      requester: req.user,
      fromDate: req.query.fromDate,
      toDate: req.query.toDate,
      topN: req.query.topN,
    });
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getProductMaster,
  getActiveEmployees,
  getAllEmployees,
  getEmployeeJobHistory,
  getTopCustomers,
  getTopProducts,
  getTopSales,
};
