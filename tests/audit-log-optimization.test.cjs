'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

let Database;
try {
  Database = require('better-sqlite3');
} catch {
  Database = require('node:sqlite').DatabaseSync;
}

const root = path.resolve(__dirname, '..');
const migrationsDir = path.join(root, 'migrations');
const downMarker = /--\s*(?:---+)?\s*(?:DOWN|@down|Rollback)\s*(?:---+)?/i;
const searchSql = fs.readFileSync(path.join(root, 'db', 'queries', 'audit_log_search.sql'), 'utf8');

function createDatabase(t) {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');

  const migrations = fs
    .readdirSync(migrationsDir)
    .filter((file) => /^\d+[-_].*\.sql$/i.test(file) && !file.endsWith('.down.sql'))
    .sort((left, right) => {
      const leftNumber = Number.parseInt(left, 10);
      const rightNumber = Number.parseInt(right, 10);
      return leftNumber - rightNumber || left.localeCompare(right);
    });
  assert.ok(migrations.length > 0, `at least one migration must be loaded from ${migrationsDir}`);

  for (const migration of migrations) {
    const sql = fs
      .readFileSync(path.join(migrationsDir, migration), 'utf8')
      .split(downMarker)[0]
      .replace(/^[ \t]*BEGIN(?:\s+(?:IMMEDIATE|EXCLUSIVE))?(?:\s+TRANSACTION)?;[ \t]*$/gim, '')
      .replace(/^[ \t]*(?:COMMIT|END)(?:\s+TRANSACTION)?;[ \t]*$/gim, '');
    db.exec(sql);
  }

  t.after(() => db.close());
  return db;
}

function getQuery(name) {
  const match = searchSql.match(new RegExp(`-- QUERY: ${name}[^\\r\\n]*\\r?\\n([\\s\\S]*?;)`));
  assert.ok(match, `expected ${name} query in audit_log_search.sql`);
  return match[1];
}

function insertAudit(db, performedBy, action, tableName, timestamp, recordId = 'R-1') {
  db.prepare(
    `INSERT INTO audit_log
       (performedBy, action, tableName, recordId, details, timestamp)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(performedBy, action, tableName, recordId, '{"before":null,"after":{"status":"Active"}}', timestamp);
}

test('audit log migration preserves the application schema and classifies supported actions', (t) => {
  const db = createDatabase(t);
  db.prepare(
    `INSERT INTO app_user
       (firstName, lastName, email, passwordHash, role, status, stamp)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run('Audit', 'Admin', 'audit-admin@example.invalid', 'TEST_ONLY', 'Superadmin', 'Active', 'CREATED test');

  for (const action of ['CREATED', 'EDITED', 'DELETED', 'RESTORED', 'RIGHTS_UPDATED', 'BLOCKED', 'UNBLOCKED']) {
    insertAudit(db, 'audit-admin@example.invalid', action, 'CUSTOMER', `2026-01-01 00:00:0${action.length % 10}`);
  }
  insertAudit(db, 'orphan@example.invalid', 'EDITED', 'CUSTOMER', '2026-01-01 00:00:10');

  const rows = db
    .prepare(
      `SELECT performed_by, action_category, is_unknown_action, actor_name, is_orphaned_user
       FROM v_audit_log_viewer
       ORDER BY audit_id`
    )
    .all();

  assert.deepEqual(
    rows.slice(0, 7).map(({ action_category, is_unknown_action }) => [action_category, is_unknown_action]),
    [
      ['CREATED', 0],
      ['EDITED', 0],
      ['DELETED', 0],
      ['RESTORED', 0],
      ['EDITED', 0],
      ['EDITED', 0],
      ['EDITED', 0],
    ]
  );
  assert.deepEqual(
    [rows[7].performed_by, rows[7].action_category, rows[7].is_unknown_action, rows[7].actor_name, rows[7].is_orphaned_user],
    ['orphan@example.invalid', 'EDITED', 0, 'orphan@example.invalid', 1]
  );

  const knownActor = db
    .prepare(
      `SELECT actor_name, actor_email, actor_role, actor_username, formatted_timestamp_mnl, is_orphaned_user
       FROM v_audit_log_viewer
       WHERE performed_by = ?
       ORDER BY audit_id
       LIMIT 1`
    )
    .get('audit-admin@example.invalid');
  assert.deepEqual(
    [
      knownActor.actor_name,
      knownActor.actor_email,
      knownActor.actor_role,
      knownActor.actor_username,
      knownActor.formatted_timestamp_mnl,
      knownActor.is_orphaned_user,
    ],
    ['Audit Admin', 'audit-admin@example.invalid', 'Superadmin', null, '2026-01-01 08:00:07 PHT', 0]
  );

  const viewColumns = db.prepare('PRAGMA table_info(v_audit_log_viewer)').all().map(({ name }) => name);
  assert(!viewColumns.some((name) => /password|hash|token|secret/i.test(name)));

  const columns = db.prepare('PRAGMA table_info(audit_log)').all().map(({ name }) => name);
  assert.deepEqual(columns, ['id', 'performedBy', 'action', 'tableName', 'recordId', 'details', 'timestamp']);
  assert.throws(
    () => insertAudit(db, 'audit-admin@example.invalid', 'PURGE_X', 'CUSTOMER', '2026-01-01 00:00:11'),
    /CHECK constraint failed/
  );
});

test('audit search variants seek composite indexes, preserve ordering, and reject fractional limits', (t) => {
  const db = createDatabase(t);
  db.exec('BEGIN;');
  try {
    for (let index = 0; index < 1200; index += 1) {
      const actor = index % 2 === 0 ? 'common@example.invalid' : 'other@example.invalid';
      const tableName = `TABLE_${index % 8}`;
      const timestamp = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString().replace('T', ' ').slice(0, 19);
      insertAudit(db, actor, 'CREATED', tableName, timestamp, `R-${index}`);
    }
    db.exec('COMMIT;');
  } catch (error) {
    db.exec('ROLLBACK;');
    throw error;
  }
  db.exec('ANALYZE;');

  const sharedBindings = {
    action: null,
    startTs: '2026-01-01 00:00:00',
    endTs: '2026-01-01 00:19:59',
    limit: 50,
    offset: 0,
  };
  const cases = [
    {
      name: 'ACTOR',
      bindings: { ...sharedBindings, actor: 'common@example.invalid', tableName: null },
      index: 'idx_audit_log_user_created',
    },
    {
      name: 'TABLE',
      bindings: { ...sharedBindings, tableName: 'TABLE_3' },
      index: 'idx_audit_log_table_created',
    },
    {
      name: 'RECENT',
      bindings: { ...sharedBindings },
      index: 'idx_audit_log_created_at_desc',
    },
  ];

  for (const { name, bindings, index } of cases) {
    const query = getQuery(name);
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${query}`)
      .all(bindings)
      .map(({ detail }) => detail)
      .join('\n');
    assert.match(plan, new RegExp(`USING INDEX ${index}`), `${name} should use ${index}`);
    assert.doesNotMatch(plan, /USE TEMP B-TREE/i, `${name} should not sort into a temporary B-tree`);

    const rows = db.prepare(query).all(bindings);
    assert.ok(rows.length > 0, `${name} should return matching audit rows`);
    for (let index = 1; index < rows.length; index += 1) {
      assert.ok(
        rows[index - 1].created_at >= rows[index].created_at,
        `${name} results should be sorted newest first`
      );
    }

    const fractionalLimit = { ...bindings, limit: 1.5 };
    assert.deepEqual(db.prepare(query).all(fractionalLimit), [], `${name} should fail closed for fractional limits`);
  }

  assert.throws(
    () => insertAudit(db, 'common@example.invalid', 'INSERT', 'CUSTOMER', '2026-01-02 00:00:00'),
    /CHECK constraint failed/
  );
  const firstAuditId = db.prepare('SELECT id FROM audit_log ORDER BY id LIMIT 1').get().id;
  assert.throws(
    () => db.prepare('UPDATE audit_log SET action = ? WHERE id = ?').run('EDITED', firstAuditId),
    /append-only/
  );
  assert.throws(
    () => db.prepare('DELETE FROM audit_log WHERE id = ?').run(firstAuditId),
    /append-only/
  );
});
