// S4-DBA-03: strict validation for parameterized executive report queries.
// Always bind the returned values with the database driver; never interpolate them into SQL.
'use strict';

const MAX_TOP_N = 100;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function validateIsoDate(value, fieldName) {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) {
    throw new TypeError(`${fieldName} must be an ISO date in YYYY-MM-DD format`);
  }
  if (value.startsWith('0000-')) {
    throw new RangeError(`${fieldName} must be a real calendar date`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new RangeError(`${fieldName} must be a real calendar date`);
  }
  return value;
}

function validateDateRange(startDate, endDate) {
  const start_date = validateIsoDate(startDate, 'startDate');
  const end_date = validateIsoDate(endDate, 'endDate');
  if (start_date > end_date) {
    throw new RangeError('startDate must be on or before endDate');
  }
  return { start_date, end_date };
}

function validateAsOfDate(asOfDate) {
  return validateIsoDate(asOfDate, 'asOfDate');
}

function validateTopN(value) {
  const isIntegerString = typeof value === 'string' && /^[1-9]\d{0,2}$/.test(value);
  const parsed = typeof value === 'number'
    ? value
    : isIntegerString
      ? Number(value)
      : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_TOP_N) {
    throw new RangeError(`topN must be an integer between 1 and ${MAX_TOP_N}`);
  }
  return parsed;
}

function validateEmployeeNumber(value) {
  if (typeof value !== 'string') {
    throw new TypeError('empNo must be a string');
  }
  const empNo = value.trim();
  if (!empNo || empNo.length > 10) {
    throw new RangeError('empNo must contain 1 to 10 non-whitespace characters');
  }
  return empNo;
}

module.exports = {
  MAX_TOP_N,
  validateIsoDate,
  validateDateRange,
  validateAsOfDate,
  validateTopN,
  validateEmployeeNumber,
};
