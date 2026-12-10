'use strict';

const express = require('express');
const { getHealth } = require('../controllers/healthController');
const authRouter = require('./auth');
const usersRouter = require('./users');
const navigationRouter = require('./navigation');
const dashboardRouter = require('./dashboard');
const customersRouter = require('./customers');
const productsRouter = require('./products');
const hrRouter = require('./hr');
const salesRouter = require('./sales');
const paymentsRouter = require('./payments');
const reportsRouter = require('./reports');
const adminRouter = require('./admin');

const router = express.Router();

router.get('/health', getHealth);
router.use('/auth', authRouter);
router.use('/users', usersRouter);
router.use('/navigation', navigationRouter);
router.use('/dashboard', dashboardRouter);
router.use('/customers', customersRouter);
router.use('/products', productsRouter);
router.use('/hr', hrRouter);
router.use('/jobs', hrRouter.jobsRouter);
router.use('/sales', salesRouter);
router.use('/payments', paymentsRouter);
router.use('/reports', reportsRouter);
router.use('/admin', adminRouter);

module.exports = router;
