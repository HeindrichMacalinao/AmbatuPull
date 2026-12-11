'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('role assignment API is restricted to Superadmins and blocks self-changes', () => {
  const route = read('src/app/api/users/[id]/role/route.ts');
  assert.match(route, /getAuthenticatedUser\(request\)/);
  assert.match(route, /requester\.role !== 'Superadmin'/);
  assert.match(route, /userId === requester\.userId/);
  assert.match(route, /updateUserRole\(userId, role, requester\.email\)/);
});

test('user creation cannot grant elevated roles without a Superadmin session', () => {
  const route = read('src/app/api/users/route.ts');
  assert.match(route, /assignedRole !== 'User'[\s\S]*?requester\?\.role !== 'Superadmin'/);
});
