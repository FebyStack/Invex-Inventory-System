// Running a migration again on a database that has the later ones already. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { rebuild, connect, addUser, DB } = require('./setup');

const dir = path.resolve(__dirname, '../migrations');
const FILES = fs.readdirSync(dir).filter((f) => /^0.*\.sql$/.test(f) && f >= '018').sort();
const later = (file) => FILES.filter((f) => f > file);
let db;
let built;

/** Runs the file and returns the notices that name other files. */
async function run(file) {
  const said = [];
  const listen = ({ message }) => said.push(message);
  db.on('notice', listen);
  try { await db.query(fs.readFileSync(path.join(dir, file), 'utf8')); }
  finally { db.off('notice', listen); await db.query('RESET ALL').catch(() => {}); }
  return said.filter((message) => /0\d\d_\w+\.sql/.test(message));
}
/** Everything the database is made of, as text. pg_dump puts a random word around it. */
const schema = () => execFileSync('pg_dump', ['-h', DB.host, '-p', String(DB.port), '-U', DB.user, '--schema-only', DB.database],
  { env: { ...process.env, PGPASSWORD: DB.password }, maxBuffer: 1 << 26 }).toString().replace(/^\\(un)?restrict.*$/gm, '');

before(async () => { rebuild(); built = schema(); db = await connect(); });
after(() => db?.end());

test('020 again changes nothing: the trail leaves out what it left out', async () => {
  await run('020_offline_sync.sql');
  assert.equal(schema(), built);
  const id = await addUser(db, 'dan', 'staff');
  await db.query(`UPDATE invex.users SET pin_hash = 'the-hash' WHERE id = $1`, [id]);
  const { rows } = await db.query(`SELECT * FROM invex.audit_logs WHERE table_name = 'users' AND record_id = $1`, [id]);
  assert.equal(rows.length, 2);
  assert.doesNotMatch(JSON.stringify(rows), /pin_hash|the-hash/);
});

for (const file of FILES.filter((f) => f >= '022' && f < '027')) {
  test(`${file} again names the files to run after it, and then the database is as before`, async () => {
    const said = await run(file);
    assert.equal(said.length, 1);
    assert.deepEqual(said[0].match(/0\d\d_\w+\.sql/g), later(file));
    for (const next of later(file)) await run(next);
    assert.equal(schema(), built);
  });
}

test('each file twice in order gives the same database, and names nothing', async () => {
  await db.end();
  rebuild({ upTo: '017' });
  db = await connect();
  for (const file of FILES) {
    assert.deepEqual(await run(file), [], file);
    assert.deepEqual(await run(file), [], file);
  }
  assert.equal(schema(), built);
});
