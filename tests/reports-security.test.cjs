'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  createSessionToken,
  verifySessionToken,
  SESSION_TTL_SECONDS,
} = require('../src/db/sessionTokens.cjs');
const { canViewReport } = require('../src/db/reportAccess.cjs');
const poolModule = require('../src/db/pool');

const originalSecret = process.env.SESSION_SECRET;
const originalNodeEnv = process.env.NODE_ENV;
const testSecret = 'test-session-signing-secret-with-more-than-32-characters';

test('session tokens are signed, time limited, and contain only a user id', () => {
  process.env.SESSION_SECRET = testSecret;
  const now = Date.UTC(2026, 11, 10);
  const token = createSessionToken(12, now);
  const [encodedPayload] = token.split('.');
  const sessionPayload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));

  assert.deepEqual(verifySessionToken(token, now), { userId: 12 });
  assert.deepEqual(Object.keys(sessionPayload).sort(), ['expiresAt', 'issuedAt', 'userId', 'version']);
  assert.equal(verifySessionToken(`${token.slice(0, -1)}x`, now), null);
  assert.equal(verifySessionToken(token, now + SESSION_TTL_SECONDS * 1000), null);
  assert.equal(verifySessionToken(null, now), null);
});

test('session tokens reject invalid user ids and weak signing secrets', () => {
  process.env.SESSION_SECRET = testSecret;
  assert.throws(() => createSessionToken(0), /positive integer/);

  process.env.SESSION_SECRET = 'too-short';
  assert.throws(() => createSessionToken(12), /strong SESSION_SECRET/);
  assert.equal(verifySessionToken('not-a-token'), null);

  process.env.NODE_ENV = 'production';
  process.env.SESSION_SECRET = 'ambatu_development_secret_key_change_in_production_32chars';
  assert.throws(() => createSessionToken(12), /strong SESSION_SECRET/);
});

test('report permissions are granular and job history needs both rights', () => {
  assert.equal(canViewReport('User', 'report.top_sales', ['report.top_sales']), true);
  assert.equal(canViewReport('User', 'report.top_sales', ['report.top_customers']), false);
  assert.equal(
    canViewReport('User', 'report.emp_job_history', ['report.emp_job_history'], true),
    false
  );
  assert.equal(
    canViewReport(
      'User',
      'report.emp_job_history',
      ['report.emp_job_history', 'jobhistory.view'],
      true
    ),
    true
  );
  assert.equal(canViewReport('Admin', 'report.emp_job_history', [], true), false);
  assert.equal(canViewReport('Superadmin', 'report.emp_job_history', [], true), true);
});

test('PostgreSQL pool honors a configured direct database URL', async () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalPostgresUrl = process.env.POSTGRES_URL;
  const originalDbHost = process.env.DB_HOST;
  const originalPgHost = process.env.PGHOST;
  process.env.DATABASE_URL = 'postgres://report-test@db.example.invalid:5432/reports';
  delete process.env.POSTGRES_URL;
  delete process.env.DB_HOST;
  delete process.env.PGHOST;

  try {
    const pool = poolModule.createPool();
    assert.equal(pool.options.connectionString, process.env.DATABASE_URL);
    await poolModule.closePool();
  } finally {
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
    if (originalDbHost === undefined) delete process.env.DB_HOST;
    else process.env.DB_HOST = originalDbHost;
    if (originalPgHost === undefined) delete process.env.PGHOST;
    else process.env.PGHOST = originalPgHost;
  }
});

test.after(() => {
  if (originalSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = originalSecret;
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;
});
