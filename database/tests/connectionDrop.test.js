// A database connection that drops while it is in use fails that one request; the server keeps running.
// Each case runs in its own process, because the failure it guards against ends the process. Run: pnpm test
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { DB, ASK_DB, rebuild } = require('./setup');

before(rebuild);

const run = (code) => spawnSync(process.execPath, ['-e', code], {
  cwd: path.join(__dirname, '../..'),
  encoding: 'utf8',
  timeout: 20_000,
  env: {
    ...process.env, DB_HOST: DB.host, DB_PORT: String(DB.port), DB_NAME: DB.database, DB_USER: DB.user, DB_PASSWORD: DB.password,
    DB_SSL: 'false', DATABASE_URL: '', NODE_ENV: 'test', ASK_DB_USER: ASK_DB.user, ASK_DB_PASSWORD: ASK_DB.password,
    // Ends one connection from another one, as a restarting or sleeping database does.
    CUT: "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND application_name = 'cut-me'",
  },
});
const survives = (work) => {
  const r = run(`
    const { pool, query, actor } = require('./backend/src/config/db');
    const { withTransaction } = require('./backend/src/utils/transaction');
    const { runSql } = require('./backend/services/askSql');
    const cut = () => new (require('pg').Pool)(pool.options).query(process.env.CUT);
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    (async () => {
      const failure = await (${work})().then(() => 'saved', (err) => err.message);
      await wait(200);
      const { rows } = await query("SELECT count(*)::int AS n FROM invex.categories WHERE name LIKE 'Dropped%'");
      console.log(JSON.stringify({ failure, saved: rows[0].n }));
      process.exit(0);
    })();`);
  assert.equal(r.status, 0, `the process ended: ${r.stderr.slice(-600)}`);
  const out = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.notEqual(out.failure, 'saved');
  assert.equal(out.saved, 0);
};

test('between two steps of a save', () => survives(`() => withTransaction(async (client) => {
  await client.query("SET application_name = 'cut-me'");
  await client.query("INSERT INTO invex.categories (name) VALUES ('Dropped 1')");
  await cut();
  await wait(100);
  await client.query("INSERT INTO invex.categories (name) VALUES ('Dropped 2')");
})`));

test('during a step of a save', () => survives(`() => withTransaction(async (client) => {
  await client.query("SET application_name = 'cut-me'");
  await client.query("INSERT INTO invex.categories (name) VALUES ('Dropped 1')");
  await Promise.all([client.query('SELECT pg_sleep(5)'), wait(100).then(cut)]);
})`));

test('while Ask reads its answer', () => survives(`async () => {
  const [, answer] = await Promise.all([
    wait(300).then(() => new (require('pg').Pool)(pool.options).query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND usename = 'invex_ask_reader'")),
    runSql('SELECT pg_sleep(5)', { locationId: null, role: 'super_admin' }).then(() => null, (err) => err),
  ]);
  if (answer) throw answer;
}`));
