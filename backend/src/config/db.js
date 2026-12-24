const { AsyncLocalStorage } = require('node:async_hooks');
const { Pool } = require('pg');
const config = require('./env');
const { slots } = require('../utils/slots');
const { setZone } = require('../utils/dbTime');

// A Pool opens no connection until the first query, so the server still boots without a reachable database.
const pool = new Pool({
  ...(config.db.connectionString
    ? { connectionString: config.db.connectionString }
    : {
      host: config.db.host,
      port: config.db.port,
      database: config.db.database,
      user: config.db.user,
      password: config.db.password,
    }),
  ssl: config.db.ssl,
  max: config.db.poolMax,
  // With a pool of 3 on Supabase, a request waiting for a connection gives up after 10 s instead of hanging.
  connectionTimeoutMillis: 10_000,
  // A line can die without a word (Wi-Fi, a sleeping database), and then no answer ever comes. The database stops a query
  // of its own accord first (below); this is for when it cannot say so. A job that needs longer (a backup) says so:
  // query({ text, query_timeout: ms }), with SET LOCAL statement_timeout before it.
  query_timeout: 35_000,
  keepAlive: true,
  options: '-c search_path=invex',
  // Poolers such as Supabase's may ignore startup options, so set the schema on every new connection too. The pool
  // waits for this before it hands the connection out, so no other query runs on it at the same time.
  // The last one ends what a server that went away left half done, with the rows it had locked.
  onConnect: (client) => client.query(`SET search_path TO invex, public; SET statement_timeout = '30s';
    SET idle_in_transaction_session_timeout = '60s'; SHOW timezone`)
    .then((results) => setZone(results.at(-1).rows[0].TimeZone))
    .catch((err) => {
      if (isStuck(err)) throw err;
      console.error('❌ search_path:', err.message);
    }),
});

// A remote database can drop idle connections; the pool discards that client, so log it instead of exiting.
pool.on('error', (err) => {
  console.error('❌ Idle database connection closed:', err.message);
});

// A connection in use reports a drop on itself, not on the pool, and an unheard error ends the whole server.
// The request that was using it still fails, and its transaction is undone.
pool.on('connect', (client) => {
  client.on('error', (err) => console.error('❌ Database connection closed:', err.message));
});

/**
 * Who the request being handled is from: { user_id, device_id }, the shared device only when it is one, and then the
 * person only once a PIN said who. Set by the authenticate middleware, read below, by withTransaction and by
 * logActivity. The audit trigger (fn_audit_row, migrations 005 and 022) records both.
 */
const actor = new AsyncLocalStorage();
const setActor = (client, { user_id, device_id }) => client.query(
  "SELECT set_config('app.user_id', $1, true), set_config('app.device_id', $2, true)", [String(user_id ?? ''), String(device_id ?? '')]);

/** No answer came in time (query_timeout). The connection still waits for it, so it takes no ROLLBACK: throw it away. */
const isStuck = (err) => err?.message === 'Query read timeout';

/** The database cannot be reached, or closed the connection: nothing is wrong with what was asked. */
const isAway = (err) => /^(08|57P0|53300|55000$)/.test(err?.code) || /^(ECONNREFUSED|ECONNRESET|EPIPE|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH)$/.test(err?.code)
  || /^(Connection terminated|Client has encountered a connection error|timeout exceeded when trying to connect)/.test(err?.message);

// One person gets at most half of the connections, whatever they ask for at the same time; the rest of it waits.
const share = slots({ each: Math.ceil(config.db.poolMax / 2), ms: 10_000 });
/** A place for one more connection, given back by calling the result. Inside a transaction (`holds`) there is one already. */
const takeShare = async (who) => (!who || who.holds ? () => {} : share(who.device_id ? `device ${who.device_id}` : who.user_id));

// A single write to one of the five audited tables (the triggers in migration 005), outside withTransaction.
const AUDITED_WRITE = /^\s*(?:insert\s+into|update|delete\s+from)\s+invex\.(?:products|product_stock|orders|stock_adjustments|users)\b/i;

/** True when a database was configured (DATABASE_URL or DB_HOST); false means the defaults are in use. */
const hasDbConfig = () => Boolean(config.db.connectionString || process.env.DB_HOST);

/**
 * Execute a SQL query against the database.
 * @param {string} text - SQL query string
 * @param {Array} params - Query parameters
 * @returns {Promise<import('pg').QueryResult>}
 */
const query = async (text, params) => {
  const giveBack = await takeShare(actor.getStore());
  try { return await run(text, params); } finally { giveBack(); }
};

const run = async (text, params) => {
  const start = Date.now();
  const who = actor.getStore();
  let result;
  if (who && AUDITED_WRITE.test(text)) {
    // set_config(..., true) lasts for one transaction, so the write gets its own.
    const client = await pool.connect();
    let failed;
    try {
      await client.query('BEGIN');
      await setActor(client, who);
      result = await client.query(text, params);
      await client.query('COMMIT');
    } catch (err) {
      failed = isStuck(err) ? err : await client.query('ROLLBACK').then(() => undefined, (e) => e);
      throw err;
    } finally {
      client.release(failed);
    }
  } else {
    result = await pool.query(text, params);
  }
  if (config.nodeEnv === 'development') {
    console.log('🔍 Query:', { text: text.substring(0, 80), duration: `${Date.now() - start}ms`, rows: result.rowCount });
  }
  return result;
};

module.exports = { pool, query, isStuck, isAway, hasDbConfig, actor, setActor, takeShare };
