// S4-DBA-03 parameter validation tests.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_TOP_N, validateDateRange, validateAsOfDate, validateTopN, validateEmployeeNumber,
} = require('../src/db/reportParams.cjs');

test('accepts inclusive ISO date range including equal boundaries', () => {
  assert.deepEqual(validateDateRange('2026-12-01', '2026-12-01'), {
    start_date: '2026-12-01', end_date: '2026-12-01',
  });
  assert.equal(validateAsOfDate('2026-12-10'), '2026-12-10');
});

test('rejects malformed, impossible, and reversed dates', () => {
  assert.throws(() => validateDateRange('2026-02-30', '2026-03-01'), /real calendar date/);
  assert.throws(() => validateAsOfDate('0000-01-01'), /real calendar date/);
  assert.throws(() => validateDateRange('2026-03-02', '2026-03-01'), /on or before/);
  assert.throws(() => validateAsOfDate('12/10/2026'), /YYYY-MM-DD/);
});

test('accepts only integer Top N values from 1 through 100', () => {
  assert.equal(validateTopN(1), 1);
  assert.equal(validateTopN('100'), MAX_TOP_N);
  for (const bad of [
    0, -1, 101, 1.5, 'abc', '1e2', ' 1', '01', '1.5', '', true, null, undefined,
  ]) {
    assert.throws(() => validateTopN(bad), /topN must be an integer/);
  }
});

test('validates selected employee number', () => {
  assert.equal(validateEmployeeNumber(' E-001 '), 'E-001');
  assert.throws(() => validateEmployeeNumber('   '), /1 to 10/);
  assert.throws(() => validateEmployeeNumber('EMPLOYEE-0001'), /1 to 10/);
});
