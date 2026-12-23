// Migration 027 on a database that already holds data from the version before it. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { rebuild, connect, seed, applyMigration, addUser } = require('./setup');

const FILE = '027_system_health.sql';
let db;
let ids;
let was;
const rows = async (sql, params) => (await db.query(sql, params)).rows;
const contents = async () => ({
  users: await rows(`SELECT to_jsonb(u) - 'guide_seen_at' AS row FROM invex.users u ORDER BY id`),
  notifications: await rows('SELECT * FROM invex.notifications ORDER BY id'),
  stock: await rows('SELECT * FROM invex.product_stock ORDER BY id'),
  audit: await rows('SELECT count(*)::int AS n FROM invex.audit_logs'),
});
const note = (type) => db.query(`INSERT INTO invex.notifications (type, dedup_key, title, body) VALUES ($1, $1, 'x', 'x')`, [type]);

before(async () => {
  rebuild({ upTo: '026' });
  db = await connect();
  ids = await seed(db);
  await note('RESTOCK');
  // As a part that was merged before this one would do: its type has to stay.
  await db.query(`ALTER TABLE invex.notifications DROP CONSTRAINT notifications_type_check,
    ADD CONSTRAINT notifications_type_check CHECK (type IN ('LOW_STOCK', 'OUT_OF_STOCK', 'EXPIRING_BATCH', 'EXPIRED_BATCH', 'RESTOCK', 'FROM_ANOTHER_PART'))`);
  was = await contents();
  applyMigration(FILE);
  applyMigration(FILE); // running it twice changes nothing more
});
after(() => db?.end());

test('nothing that was there changes, and nobody has seen the guide', async () => {
  assert.deepEqual(await contents(), was);
  assert.deepEqual(await rows('SELECT DISTINCT guide_seen_at FROM invex.users'), [{ guide_seen_at: null }]);
});

test('BACKUP is one more kind of alert, next to the ones that were allowed', async () => {
  await note('BACKUP');
  await note('FROM_ANOTHER_PART');
  await assert.rejects(note('SOMETHING_ELSE'), /notifications_type_check/);
  const [{ def }] = await rows(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'notifications_type_check'`);
  assert.equal(def.match(/BACKUP/g).length, 1);
});

test('one backup at a time, and one a night', async () => {
  const start = (day, setUp = true) => db.query('INSERT INTO invex.backup_runs (day, set_up) VALUES ($1, $2)', [day, setUp]);
  const end = () => db.query('UPDATE invex.backup_runs SET finished_at = now(), ok = TRUE WHERE finished_at IS NULL');
  await start('2026-01-01');
  await assert.rejects(start(null), /duplicate key/);
  await end();
  await assert.rejects(start('2026-01-01'), /duplicate key/);
  await start('2026-01-01', false); // a server without a folder said so; that does not take the night from one that has it
  await end();
  await start(null);
  await end();
  await start(null);
  await end();
  // One that a stopping server cut off leaves the night free.
  await db.query(`UPDATE invex.backup_runs SET stopped = TRUE, ok = FALSE WHERE day = '2026-01-01' AND set_up`);
  await start('2026-01-01');
  await end();
  await assert.rejects(db.query('INSERT INTO invex.backup_runs (finished_at) VALUES (now())'), /check/, 'a finished one went well or not');
});

test('an account that is removed keeps its events', async () => {
  const id = await addUser(db, 'new-one', 'staff', ids.storeA);
  await db.query(`INSERT INTO invex.security_events (type, user_id, username) VALUES ('sign_in_failed', $1, 'new-one')`, [id]);
  await db.query(`INSERT INTO invex.server_errors (method, path, status, message, user_id) VALUES ('GET', '/', 500, 'x', $1)`, [id]);
  await db.query('DELETE FROM invex.users WHERE id = $1', [id]);
  assert.deepEqual(await rows('SELECT user_id, username FROM invex.security_events'), [{ user_id: null, username: 'new-one' }]);
  assert.deepEqual(await rows('SELECT user_id FROM invex.server_errors'), [{ user_id: null }]);
});

test('only the owner reads the new tables', async () => {
  for (const table of ['security_events', 'server_errors', 'push_failures', 'backup_runs']) {
    assert.deepEqual(await rows(`SELECT grantee FROM information_schema.role_table_grants
      WHERE table_schema = 'invex' AND table_name = $1 AND grantee <> 'postgres'`, [table]), [], table);
  }
});
