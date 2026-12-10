'use strict';

const crypto = require('node:crypto');

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
const DEVELOPMENT_SECRET =
  'ambatu_development_secret_key_change_in_production_32chars';

function getSessionSecret() {
  const secret = process.env.SESSION_SECRET;
  if (
    typeof secret !== 'string' ||
    secret.length < 32 ||
    (process.env.NODE_ENV === 'production' && secret === DEVELOPMENT_SECRET)
  ) {
    throw new Error('A strong SESSION_SECRET must be configured for authenticated sessions');
  }
  return secret;
}

/**
 * @param {number} userId
 * @param {number} [nowMs]
 * @returns {string}
 */
function createSessionToken(userId, nowMs = Date.now()) {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new TypeError('Session userId must be a positive integer');
  }

  const issuedAt = Math.floor(nowMs / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      version: 1,
      userId,
      issuedAt,
      expiresAt: issuedAt + SESSION_TTL_SECONDS,
    })
  ).toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payload)
    .digest('base64url');
  return `${payload}.${signature}`;
}

/**
 * @param {string | null | undefined} token
 * @param {number} [nowMs]
 * @returns {{ userId: number } | null}
 */
function verifySessionToken(token, nowMs = Date.now()) {
  if (typeof token !== 'string' || token.length > 2048) return null;
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra !== undefined || !/^[A-Za-z0-9_-]+$/.test(signature)) {
    return null;
  }

  let secret;
  try {
    secret = getSessionSecret();
  } catch {
    return null;
  }

  const expected = crypto.createHmac('sha256', secret).update(payload).digest();
  let supplied;
  try {
    supplied = Buffer.from(signature, 'base64url');
  } catch {
    return null;
  }
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
    return null;
  }

  let session;
  try {
    session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  const now = Math.floor(nowMs / 1000);
  if (
    !session ||
    session.version !== 1 ||
    !Number.isSafeInteger(session.userId) ||
    session.userId <= 0 ||
    !Number.isSafeInteger(session.issuedAt) ||
    !Number.isSafeInteger(session.expiresAt) ||
    session.issuedAt > now + 60 ||
    session.expiresAt <= now ||
    session.expiresAt <= session.issuedAt ||
    session.expiresAt - session.issuedAt > SESSION_TTL_SECONDS
  ) {
    return null;
  }

  return { userId: session.userId };
}

module.exports = { SESSION_TTL_SECONDS, createSessionToken, verifySessionToken };
