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
});

// Poolers such as Supabase's may ignore startup options, so set the schema on every new connection too.
pool.on('connect', (client) => {
  client.query('SET search_path TO invex, public').catch((err) => console.error('❌ search_path:', err.message));
});

// A remote database can drop idle connections; the pool discards that client, so log it instead of exiting.
pool.on('error', (err) => {
  console.error('❌ Idle database connection closed:', err.message);
});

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
  const result = await pool.query(text, params);
  if (config.nodeEnv === 'development') {
    console.log('🔍 Query:', { text: text.substring(0, 80), duration: `${Date.now() - start}ms`, rows: result.rowCount });
  }
  return result;
};

module.exports = { pool, query, hasDbConfig };
