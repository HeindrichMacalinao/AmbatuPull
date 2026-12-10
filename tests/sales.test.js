'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');

const dbPool = require('../src/db/pool');
const { createApp } = require('../src/expressApp');

const activeCustomer = { custNo: 'C-001', custName: 'Acme Corp', status: 'Active' };
const inactiveCustomer = { custNo: 'C-002', custName: 'Inactive Corp', status: 'Inactive' };
const activeEmployee = { empNo: 'E-001', firstName: 'Alex', lastName: 'Sales', status: 'Active' };
const inactiveEmployee = { empNo: 'E-002', firstName: 'Pat', lastName: 'Former', status: 'Inactive' };
const products = [
  { prodCode: 'P-001', description: 'Price Change Item', status: 'Active' },
  { prodCode: 'P-002', description: 'Second Item', status: 'Active' },
];

function createState() {
  return {
    sales: [{
      transNo: 'TR000009',
      salesDate: '2026-01-01',
      custNo: activeCustomer.custNo,
      empNo: activeEmployee.empNo,
      status: 'Active',
      stamp: 'CREATED fixture',
    }],
    details: [],
    customers: [activeCustomer, inactiveCustomer],
    employees: [activeEmployee, inactiveEmployee],
    products,
    prices: [
      { prodCode: 'P-001', effDate: '2026-01-01', unitPrice: 10, status: 'Active' },
      { prodCode: 'P-001', effDate: '2026-02-01', unitPrice: 15, status: 'Active' },
      { prodCode: 'P-001', effDate: '2026-02-15', unitPrice: 99, status: 'Inactive' },
      { prodCode: 'P-001', effDate: '2026-03-01', unitPrice: 25, status: 'Active' },
      { prodCode: 'P-002', effDate: '2026-01-01', unitPrice: 7.25, status: 'Active' },
      { prodCode: 'P-002', effDate: '2026-02-01', unitPrice: 50, status: 'Inactive' },
    ],
    queries: [],
  };
}

function result(rows = []) {
  return { rows, rowCount: rows.length };
}

function latestPrice(state, prodCode, salesDate) {
  return state.prices
    .filter((price) => price.prodCode === prodCode && price.status === 'Active' && price.effDate <= salesDate)
    .sort((a, b) => b.effDate.localeCompare(a.effDate))[0];
}

function createPool(state) {
  return {
    query: async (sql, params = []) => {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      state.queries.push({ sql: normalized, params });

      if (normalized.includes('FROM user_permission')) return result();
      if (normalized.startsWith('SELECT custNo, custName, status FROM CUSTOMER')) {
        return result(state.customers.filter((customer) => customer.custNo === params[0]));
      }
      if (normalized.startsWith('SELECT empNo, firstName, lastName, status FROM EMPLOYEE')) {
        return result(state.employees.filter((employee) => employee.empNo === params[0]));
      }
      if (normalized.startsWith('SELECT transNo FROM SALES ORDER BY transNo DESC LIMIT 1')) {
        const latest = [...state.sales].sort((a, b) => b.transNo.localeCompare(a.transNo))[0];
        return result(latest ? [{ transNo: latest.transNo }] : []);
      }
      if (normalized.startsWith('INSERT INTO SALES (')) {
        const [transNo, salesDate, custNo, empNo, stamp] = params;
        state.sales.push({ transNo, salesDate, custNo, empNo, status: 'Active', stamp });
        return result();
      }
      if (normalized.startsWith('SELECT transNo, salesDate, status FROM SALES WHERE transNo = $1')) {
        return result(state.sales.filter((sale) => sale.transNo === params[0]));
      }
      if (normalized.startsWith('SELECT prodCode, description, status FROM PRODUCT')) {
        return result(state.products.filter((product) => product.prodCode === params[0]));
      }
      if (normalized.startsWith('SELECT 1 FROM SALESDETAIL')) {
        return result(state.details.some((detail) => detail.transNo === params[0] && detail.prodCode === params[1])
          ? [{ '?column?': 1 }]
          : []);
      }
      if (normalized.startsWith('SELECT unitPrice FROM PRICEHIST')) {
        const price = latestPrice(state, params[0], params[1]);
        return result(price ? [{ unitPrice: price.unitPrice }] : []);
      }
      if (normalized.startsWith('INSERT INTO SALESDETAIL (')) {
        const [transNo, prodCode, quantity, stamp] = params;
        state.details.push({ transNo, prodCode, quantity, status: 'Active', stamp });
        return result();
      }
      if (normalized.startsWith('SELECT * FROM SALESDETAIL WHERE transNo = $1 AND prodCode = $2')) {
        return result(state.details.filter((detail) => detail.transNo === params[0] && detail.prodCode === params[1]));
      }
      if (normalized.startsWith('UPDATE SALESDETAIL SET quantity = $1')) {
        const [quantity, stamp, transNo, prodCode] = params;
        const detail = state.details.find((row) => row.transNo === transNo && row.prodCode === prodCode);
        if (detail) Object.assign(detail, { quantity, stamp });
        return result();
      }
      if (normalized.startsWith("UPDATE SALESDETAIL SET status = 'Inactive'")) {
        const [stamp, transNo, prodCode] = params;
        const detail = state.details.find((row) => row.transNo === transNo && row.prodCode === prodCode);
        if (detail) Object.assign(detail, { status: 'Inactive', stamp });
        return result();
      }
      if (normalized.startsWith('SELECT sd.transNo, sd.prodCode')) {
        const [transNo, salesDate] = params;
        const onlyInactive = normalized.includes("AND sd.status = 'Inactive'");
        const onlyActive = normalized.includes("AND sd.status = 'Active'");
        const rows = state.details
          .filter((detail) => detail.transNo === transNo)
          .filter((detail) => (onlyInactive ? detail.status === 'Inactive' : !onlyActive || detail.status === 'Active'))
          .map((detail) => ({
            ...detail,
            description: state.products.find((product) => product.prodCode === detail.prodCode)?.description ?? null,
            unitPrice: latestPrice(state, detail.prodCode, salesDate)?.unitPrice ?? 0,
          }));
        return result(rows);
      }
      if (normalized.startsWith('INSERT INTO audit_log')) return result();

      throw new Error(`Unexpected sales test query: ${normalized}`);
    },
  };
}

async function startSalesApi(t) {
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

async function request(baseUrl, headers, path, { method = 'GET', body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function createSale(api, salesDate, values = {}) {
  return request(api.baseUrl, api.headers, '/api/sales', {
    method: 'POST',
    body: { salesDate, custNo: activeCustomer.custNo, empNo: activeEmployee.empNo, ...values },
  });
}

test('sales headers generate immutable transaction numbers and require active customer and salesperson', async (t) => {
  const api = await startSalesApi(t);

  const first = await createSale(api, '2026-02-01', { transNo: 'T-FORGED' });
  assert.equal(first.status, 201);
  assert.equal(first.body.transNo, 'TR000010');
  assert.notEqual(first.body.transNo, 'T-FORGED');

  const second = await createSale(api, '2026-02-02');
  assert.equal(second.status, 201);
  assert.equal(second.body.transNo, 'TR000011');

  const startingSaleCount = api.state.sales.length;
  for (const [label, values] of [
    ['unknown customer', { custNo: 'C-MISSING' }],
    ['inactive customer', { custNo: inactiveCustomer.custNo }],
    ['unknown salesperson', { empNo: 'E-MISSING' }],
    ['inactive salesperson', { empNo: inactiveEmployee.empNo }],
  ]) {
    const invalid = await createSale(api, '2026-02-03', values);
    assert.equal(invalid.status, 400, label);
  }
  assert.equal(api.state.sales.length, startingSaleCount, 'invalid references must not insert a sale');
});

test('sale lines resolve the latest active price at, before, and after effective-date boundaries', async (t) => {
  const api = await startSalesApi(t);
  const scenarios = [
    { date: '2026-01-31', expected: 10 },
    { date: '2026-02-01', expected: 15 },
    { date: '2026-02-20', expected: 15 },
  ];
  const sales = [];

  for (const scenario of scenarios) {
    const sale = await createSale(api, scenario.date);
    assert.equal(sale.status, 201);
    const line = await request(api.baseUrl, api.headers, `/api/sales/${sale.body.transNo}/details`, {
      method: 'POST',
      body: { prodCode: 'P-001', quantity: 2 },
    });
    assert.equal(line.status, 201);
    assert.equal(line.body.unitPrice, scenario.expected);
    assert.equal(line.body.lineTotal, scenario.expected * 2);
    sales.push(sale.body.transNo);
  }

  const noEligiblePriceSale = await createSale(api, '2025-12-31');
  assert.equal(noEligiblePriceSale.status, 201);
  const noPriceLine = await request(api.baseUrl, api.headers, `/api/sales/${noEligiblePriceSale.body.transNo}/details`, {
    method: 'POST',
    body: { prodCode: 'P-001', quantity: 1 },
  });
  assert.equal(noPriceLine.status, 400);
  assert.match(noPriceLine.body.error, /No active price found/);

  api.state.prices.push({
    prodCode: 'P-001',
    effDate: '2026-02-21',
    unitPrice: 30,
    status: 'Active',
  });
  const historical = await request(api.baseUrl, api.headers, `/api/sales/${sales[2]}/details?status=all`);
  assert.equal(historical.status, 200);
  assert.equal(historical.body.details[0].unitPrice, 15, 'a later catalog price must not reprice an earlier sale');
  assert.equal(historical.body.details[0].lineTotal, 30);
});

test('sale line items can be added, quantity-edited, and soft-deleted with recalculated totals', async (t) => {
  const api = await startSalesApi(t);
  const sale = await createSale(api, '2026-02-20');
  assert.equal(sale.status, 201);
  const transNo = sale.body.transNo;

  const first = await request(api.baseUrl, api.headers, `/api/sales/${transNo}/details`, {
    method: 'POST',
    body: { prodCode: 'P-001', quantity: 3 },
  });
  assert.equal(first.status, 201);
  assert.equal(first.body.lineTotal, 45);

  const second = await request(api.baseUrl, api.headers, `/api/sales/${transNo}/details`, {
    method: 'POST',
    body: { prodCode: 'P-002', quantity: 2 },
  });
  assert.equal(second.status, 201);
  assert.equal(second.body.unitPrice, 7.25);
  assert.equal(second.body.lineTotal, 14.5);

  const edit = await request(api.baseUrl, api.headers, `/api/sales/${transNo}/details/P-001`, {
    method: 'PUT',
    body: { quantity: 4 },
  });
  assert.equal(edit.status, 200);
  assert.equal(edit.body.quantity, 4);

  const editedLines = await request(api.baseUrl, api.headers, `/api/sales/${transNo}/details?status=all`);
  assert.equal(editedLines.status, 200);
  const editedFirst = editedLines.body.details.find((line) => line.prodCode === 'P-001');
  assert.equal(editedFirst.unitPrice, 15);
  assert.equal(editedFirst.lineTotal, 60);
  assert.equal(editedLines.body.totalAmount, 74.5);

  const deletion = await request(api.baseUrl, api.headers, `/api/sales/${transNo}/details/P-001`, {
    method: 'DELETE',
  });
  assert.equal(deletion.status, 200);
  assert.equal(deletion.body.status, 'Inactive');

  const afterDelete = await request(api.baseUrl, api.headers, `/api/sales/${transNo}/details?status=all`);
  assert.equal(afterDelete.status, 200);
  assert.equal(afterDelete.body.details.length, 2, 'soft delete preserves the line item');
  assert.equal(afterDelete.body.details.find((line) => line.prodCode === 'P-001').status, 'Inactive');
  assert.equal(afterDelete.body.totalAmount, 14.5, 'inactive lines are excluded from the sale total');
});
