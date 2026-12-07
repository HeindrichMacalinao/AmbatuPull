'use strict';

const express = require('express');
const { recordPayment } = require('../controllers/salesController');
const { authenticate, requireRight } = require('../middleware/authMiddleware');

const router = express.Router();
router.use(authenticate);

// Payment Recording API (S4-DEV-03)
router.post('/', requireRight('payment.add'), recordPayment);

module.exports = router;
