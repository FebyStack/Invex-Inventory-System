const { AsyncLocalStorage } = require('node:async_hooks');
const { Pool } = require('pg');
const config = require('./env');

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
  options: '-c search_path=invex',
  // Poolers such as Supabase's may ignore startup options, so set the schema on every new connection too. The pool
  // waits for this before it hands the connection out, so no other query runs on it at the same time.
  onConnect: (client) => client.query('SET search_path TO invex, public')
    .catch((err) => console.error('❌ search_path:', err.message)),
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
 * The signed-in user's id for the request being handled (set by the authenticate middleware, read below and by
 * withTransaction). The audit trigger (fn_audit_row, migration 005) records it as audit_logs.changed_by.
 */
const actor = new AsyncLocalStorage();
const SET_ACTOR = "SELECT set_config('app.user_id', $1, true)";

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
  const start = Date.now();
  const userId = actor.getStore();
  let result;
  if (userId != null && AUDITED_WRITE.test(text)) {
    // set_config(..., true) lasts for one transaction, so the write gets its own.
    const client = await pool.connect();
    let failed;
    try {
      await client.query('BEGIN');
      await client.query(SET_ACTOR, [String(userId)]);
      result = await client.query(text, params);
      await client.query('COMMIT');
    } catch (err) {
      failed = await client.query('ROLLBACK').then(() => undefined, (e) => e);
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

module.exports = { pool, query, hasDbConfig, actor, SET_ACTOR };
