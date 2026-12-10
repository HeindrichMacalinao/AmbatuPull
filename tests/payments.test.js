'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');

const dbPool = require('../src/db/pool');
const { createApp } = require('../src/expressApp');

function createState() {
  return {
    sale: {
      transNo: 'TR000777',
      salesDate: '2026-02-10',
      custNo: 'C-001',
      status: 'Active',
    },
    details: [
      { transNo: 'TR000777', prodCode: 'P-100', quantity: 2, status: 'Active' },
      { transNo: 'TR000777', prodCode: 'P-200', quantity: 1, status: 'Active' },
    ],
    prices: [
      { prodCode: 'P-100', effDate: '2026-01-01', unitPrice: 40.25, status: 'Active' },
      { prodCode: 'P-100', effDate: '2026-02-15', unitPrice: 50, status: 'Active' },
      { prodCode: 'P-200', effDate: '2026-01-01', unitPrice: 19.5, status: 'Active' },
    ],
    payments: [],
    queries: [],
  };
}

function result(rows = []) {
  return { rows, rowCount: rows.length };
}

function currentTotal(state) {
  return Math.round(state.details
    .filter((line) => line.transNo === state.sale.transNo && line.status === 'Active')
    .reduce((sum, line) => {
      const historicalPrice = state.prices
        .filter((price) =>
          price.prodCode === line.prodCode &&
          price.status === 'Active' &&
          price.effDate <= state.sale.salesDate
        )
        .sort((a, b) => b.effDate.localeCompare(a.effDate))[0];
      return sum + line.quantity * (historicalPrice?.unitPrice ?? 0);
    }, 0) * 100) / 100;
}

function createPool(state) {
  return {
    query: async (sql, params = []) => {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      state.queries.push({ sql: normalized, params });

      if (normalized.includes('FROM user_permission')) return result();
      if (normalized.startsWith('SELECT transNo, salesDate, status FROM SALES WHERE transNo = $1')) {
        return result(state.sale.transNo === params[0] ? [state.sale] : []);
      }
      if (normalized.startsWith('SELECT 1 FROM PAYMENT WHERE ORNo = $1')) {
        return result(state.payments.some((payment) => payment.ORNo === params[0]) ? [{ '?column?': 1 }] : []);
      }
      if (normalized.includes('AS totalAmount') && normalized.includes('FROM SALESDETAIL sd')) {
        return result([{ totalAmount: currentTotal(state) }]);
      }
      if (normalized.includes('AS totalPaid') && normalized.includes('FROM PAYMENT WHERE transNo = $1')) {
        const totalPaid = state.payments
          .filter((payment) => payment.transNo === params[0] && payment.status === 'Active')
          .reduce((sum, payment) => sum + payment.amount, 0);
        return result([{ totalPaid: Math.round(totalPaid * 100) / 100 }]);
      }
      if (normalized.startsWith('INSERT INTO PAYMENT (')) {
        const [ORNo, payDate, amount, transNo, stamp] = params;
        state.payments.push({ ORNo, payDate, amount, transNo, status: 'Active', stamp });
        return result();
      }
      if (normalized.startsWith('SELECT ORNo, payDate, amount, transNo, status, stamp FROM PAYMENT')) {
        const payments = state.payments
          .filter((payment) => payment.transNo === params[0] && payment.status === 'Active')
          .sort((a, b) => b.payDate.localeCompare(a.payDate) || b.ORNo.localeCompare(a.ORNo));
        return result(payments);
      }
      if (normalized.startsWith('INSERT INTO audit_log')) return result();

      throw new Error(`Unexpected payment test query: ${normalized}`);
    },
  };
}

async function startPaymentApi(t) {
  const originalGetPool = dbPool.getPool;
  const state = createState();
  dbPool.getPool = () => createPool(state);

  const server = http.createServer(createApp());
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    dbPool.getPool = originalGetPool;
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  return {
    state,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    headers: {
      'x-user-id': '1',
      'x-user-role': 'Admin',
      'x-user-email': 'admin@example.invalid',
    },
  };
}

async function request(api, path, { method = 'GET', body, headers = api.headers } = {}) {
  const response = await fetch(`${api.baseUrl}${path}`, {
    method,
    headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

function paymentBody(ORNo, amount, overrides = {}) {
  return {
    ORNo,
    transNo: 'TR000777',
    payDate: '2026-02-11',
    amount,
    ...overrides,
  };
}

test('payment API rejects invalid dates, non-positive amounts, duplicate ORNo, and overpayment', async (t) => {
  const api = await startPaymentApi(t);

  for (const [amount, label] of [[0, 'zero'], [-1, 'negative']]) {
    const response = await request(api, '/api/payments', {
      method: 'POST',
      body: paymentBody(`OR-${label}`, amount),
    });
    assert.equal(response.status, 400, `${label} payment must be rejected`);
  }

  const invalidDate = await request(api, '/api/payments', {
    method: 'POST',
    body: paymentBody('OR-BAD-DATE', 10, { payDate: '2026-02-30' }),
  });
  assert.equal(invalidDate.status, 400);

  const overpayment = await request(api, '/api/payments', {
    method: 'POST',
    body: paymentBody('OR-OVER', 100.01),
  });
  assert.equal(overpayment.status, 400);
  assert.match(overpayment.body.error, /exceeds remaining balance/);

  const first = await request(api, '/api/payments', {
    method: 'POST',
    body: paymentBody('OR-UNIQUE', 10),
  });
  assert.equal(first.status, 201);

  const duplicate = await request(api, '/api/payments', {
    method: 'POST',
    body: paymentBody('OR-UNIQUE', 5),
  });
  assert.equal(duplicate.status, 409);
  assert.equal(api.state.payments.length, 1, 'invalid payment attempts must not mutate the ledger');
});

test('multiple partial payments update the transaction balance to exactly zero', async (t) => {
  const api = await startPaymentApi(t);
  const partialPayments = [
    { ORNo: 'OR-001', amount: 25, balance: 75 },
    { ORNo: 'OR-002', amount: 30, balance: 45 },
    { ORNo: 'OR-003', amount: 45, balance: 0 },
  ];
  let totalPaid = 0;

  for (const [index, payment] of partialPayments.entries()) {
    totalPaid += payment.amount;
    const recorded = await request(api, '/api/payments', {
      method: 'POST',
      body: paymentBody(payment.ORNo, payment.amount, {
        payDate: `2026-02-${String(11 + index).padStart(2, '0')}`,
      }),
    });
    assert.equal(recorded.status, 201);
    assert.equal(recorded.body.totalAmount, 100);
    assert.equal(recorded.body.totalPaid, totalPaid);
    assert.equal(recorded.body.remainingBalance, payment.balance);
  }

  const balance = await request(api, '/api/sales/TR000777/balance');
  assert.equal(balance.status, 200);
  assert.equal(balance.body.totalAmount, 100);
  assert.equal(balance.body.paidAmount, 100);
  assert.equal(balance.body.balance, 0);

  const ledger = await request(api, '/api/sales/TR000777/payments');
  assert.equal(ledger.status, 200);
  assert.equal(ledger.body.total, 3);
  assert.deepEqual(
    ledger.body.payments.map(({ ORNo, amount }) => ({ ORNo, amount })),
    [
      { ORNo: 'OR-003', amount: 45 },
      { ORNo: 'OR-002', amount: 30 },
      { ORNo: 'OR-001', amount: 25 },
    ]
  );
  assert.equal(api.state.payments.length, 3, 'each partial payment remains a separate ledger entry');
});
