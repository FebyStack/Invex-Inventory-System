#!/usr/bin/env node
/**
 * Applies Invex SQL files to the configured database (intended for Supabase/Postgres).
 * Uses backend/.env through backend/src/config/env.js.
 *
 * Usage:
 *   node scripts/migrate-supabase.js            # schema + migrations, skip if invex schema exists
 *   node scripts/migrate-supabase.js --force    # run even if invex schema exists
 *   node scripts/migrate-supabase.js --dry-run  # print files only
 */
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const root = path.resolve(__dirname, '..');
process.chdir(root);
const config = require('../backend/src/config/env');

const args = new Set(process.argv.slice(2));
const force = args.has('--force');
const dryRun = args.has('--dry-run');

const migrationDir = path.join(root, 'database', 'migrations');
const files = [
  path.join(root, 'database', 'database.sql'),
  ...fs.readdirSync(migrationDir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => path.join(migrationDir, f)),
];

const buildClientConfig = () => {
  if (config.db.connectionString) {
    return { connectionString: config.db.connectionString, ssl: config.db.ssl };
  }
  return {
    host: config.db.host,
    port: config.db.port,
    database: config.db.database,
    user: config.db.user,
    password: config.db.password,
    ssl: config.db.ssl,
  };
};

const shouldSkip = async (client) => {
  const { rows } = await client.query(
    "SELECT 1 FROM information_schema.schemata WHERE schema_name = 'invex'"
  );
  return rows.length > 0;
};

// database.sql builds an empty database cleanly, but on one that already has the schema (--force) its CREATEs
// raise "already exists". Fall back to statement-by-statement execution so we can skip those.
const BENIGN_CODES = new Set(['42P07', '42710', '42P06', '42701', '42P16', '42723']);
const splitStatements = (sql) => {
  const out = [];
  let cur = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  let dollarTag = null;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (inLineComment) {
      cur += ch;
      if (ch === '\n') inLineComment = false;
      i++; continue;
    }
    if (inBlockComment) {
      cur += ch;
      if (ch === '*' && next === '/') { cur += next; i += 2; inBlockComment = false; continue; }
      i++; continue;
    }
    if (dollarTag) {
      if (sql.startsWith(dollarTag, i)) { cur += dollarTag; i += dollarTag.length; dollarTag = null; continue; }
      cur += ch; i++; continue;
    }
    if (inSingle) {
      cur += ch;
      if (ch === "'" && next === "'") { cur += next; i += 2; continue; }
      if (ch === "'") inSingle = false;
      i++; continue;
    }
    if (inDouble) {
      cur += ch;
      if (ch === '"' && next === '"') { cur += next; i += 2; continue; }
      if (ch === '"') inDouble = false;
      i++; continue;
    }
    if (ch === '-' && next === '-') { inLineComment = true; cur += ch + next; i += 2; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; cur += ch + next; i += 2; continue; }
    if (ch === "'") { inSingle = true; cur += ch; i++; continue; }
    if (ch === '"') { inDouble = true; cur += ch; i++; continue; }
    if (ch === '$') {
      const m = sql.slice(i).match(/^\$[A-Za-z_0-9]*\$/);
      if (m) { dollarTag = m[0]; cur += dollarTag; i += dollarTag.length; continue; }
    }
    if (ch === ';') {
      const stmt = cur.trim();
      if (stmt) out.push(stmt);
      cur = '';
      i++; continue;
    }
    cur += ch; i++;
  }
  const tail = cur.trim();
  if (tail) out.push(tail);
  return out;
};

async function applyLenient(client, sql, label) {
  const statements = splitStatements(sql);
  let ok = 0;
  let skipped = 0;
  for (const stmt of statements) {
    try {
      await client.query('SAVEPOINT sp_stmt');
      await client.query(stmt);
      await client.query('RELEASE SAVEPOINT sp_stmt');
      ok++;
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT sp_stmt').catch(() => {});
      await client.query('RELEASE SAVEPOINT sp_stmt').catch(() => {});
      if (BENIGN_CODES.has(err.code)) {
        skipped++;
        continue;
      }
      throw err;
    }
  }
  console.log(`OK ${label} (${ok} statements, ${skipped} benign duplicates skipped)`);
}

async function main() {
  console.log('Invex Supabase migration');
  console.log('Target:', config.db.connectionString ? '[DATABASE_URL]' : `${config.db.host}:${config.db.port}/${config.db.database}`);
  console.log('Files:');
  files.forEach((f) => console.log(' -', path.relative(root, f)));

  if (dryRun) return;

  const client = new Client(buildClientConfig());
  await client.connect();
  try {
    await client.query('SET search_path TO invex, public');
    if (!force && await shouldSkip(client)) {
      console.log('Schema "invex" already exists. Use --force to run anyway. No changes made.');
      return;
    }
    // From 019 on, the older files no longer fit this database: they would bring back the old roles and site codes.
    if ((await client.query("SELECT to_regclass('invex.sessions') AS t")).rows[0].t) {
      console.log('This database already has migration 019. Apply newer migration files one by one with psql. No changes made.');
      return;
    }

    for (const file of files) {
      const sql = fs.readFileSync(file, 'utf8');
      const label = path.relative(root, file);
      console.log(`\nApplying ${label}...`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('COMMIT');
        console.log(`OK ${label}`);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        const isBaseDump = path.basename(file) === 'database.sql';
        if (isBaseDump) {
          console.warn(`Whole-file apply failed for ${label} (${err.message}); retrying statement-by-statement...`);
          await client.query('BEGIN');
          try {
            await applyLenient(client, sql, label);
            await client.query('COMMIT');
          } catch (inner) {
            await client.query('ROLLBACK').catch(() => {});
            console.error(`FAILED ${label}`);
            console.error(inner.message);
            process.exitCode = 1;
            return;
          }
        } else {
          console.error(`FAILED ${label}`);
          console.error(err.message);
          process.exitCode = 1;
          return;
        }
      }
    }

    const checks = await client.query(`
      SELECT 'tables' AS kind, count(*)::int AS count FROM information_schema.tables WHERE table_schema='invex' AND table_type='BASE TABLE'
      UNION ALL SELECT 'views', count(*)::int FROM information_schema.views WHERE table_schema='invex'
      UNION ALL SELECT 'triggers', count(DISTINCT trigger_name)::int FROM information_schema.triggers WHERE trigger_schema='invex'
    `);
    console.log('\nVerification:');
    for (const row of checks.rows) console.log(` - ${row.kind}: ${row.count}`);
    console.log('Done.');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
