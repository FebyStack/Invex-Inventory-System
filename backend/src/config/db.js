const { Pool } = require('pg');
const config = require('./env');

let pool = null;

function hasDbConfig() {
  return Boolean(config.db.connectionString || config.db.host);
}

function getPool() {
  if (pool) return pool;
  if (!config.db.connectionString && !config.db.password && config.db.host === 'localhost') {
    // Allow backend to boot for Supabase-auth-only testing without local Postgres.
    return null;
  }
  const poolConfig = config.db.connectionString
    ? { connectionString: config.db.connectionString, ssl: config.db.ssl, max: config.db.poolMax }
    : { host: config.db.host, port: config.db.port, database: config.db.database, user: config.db.user, password: config.db.password, ssl: config.db.ssl, max: config.db.poolMax, options: '-c search_path=invex' };
  pool = new Pool(poolConfig);
  pool.on('connect', (client) => { client.query('SET search_path TO invex, public').catch(() => {}); });
  pool.on('error', (err) => console.error('❌ Idle database connection closed:', err.message));
  return pool;
}

const query = async (text, params) => {
  const p = getPool();
  if (!p) throw Object.assign(new Error('Database is not configured. Set DATABASE_URL for data endpoints.'), { statusCode: 503 });
  const start = Date.now();
  const result = await p.query(text, params);
  if (config.nodeEnv === 'development') console.log('🔍 Query:', { text: text.substring(0, 80), duration: `${Date.now() - start}ms`, rows: result.rowCount });
  return result;
};

module.exports = { getPool, query, hasDbConfig };
