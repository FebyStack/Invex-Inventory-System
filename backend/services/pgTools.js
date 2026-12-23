// pg_dump and pg_restore. Where to connect goes to them in the environment, the password included: a command line can be read by
// everyone on the computer. They get nothing else of ours, so not BACKUP_KEY either.
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { text } = require('node:stream/consumers');
const { Client } = require('pg');
const config = require('../src/config/env');
const { pool } = require('../src/config/db');
const { BackupError, decrypt } = require('../src/utils/backupBox');

/** How the app itself connects: { host, port, database, user, password, ssl }. */
const connection = () => new Client(pool.options).connectionParameters;

function environment(database) {
  const { host, port, database: own, user, password, ssl } = connection();
  return {
    PATH: process.env.PATH,
    ...(process.env.SystemRoot && { SystemRoot: process.env.SystemRoot }), // Windows starts nothing without it
    LC_ALL: 'C',
    PGHOST: host,
    PGPORT: String(port),
    PGDATABASE: database ?? own,
    PGUSER: user,
    PGPASSWORD: password || '',
    PGCONNECT_TIMEOUT: '30',
    // As strict as the app's own connection: the certificate is checked.
    ...(ssl ? { PGSSLMODE: 'verify-full', PGSSLROOTCERT: config.db.sslCaPath || 'system' } : { PGSSLMODE: 'disable' }),
  };
}

/** The line that says what is wrong, without a password that may be in it. */
function reason(stderr) {
  const line = /(?:error|fatal): *(.+)/i.exec(stderr)?.[1] ?? stderr.trim().split('\n').at(-1) ?? '';
  const { password } = connection();
  return (password ? line.replaceAll(password, '…') : line).slice(0, 250) || 'it did not say why';
}

/** Starts one of them. `ended` resolves when it went well. */
function run(name, args, { database, signal } = {}) {
  const child = spawn(name, args, { env: environment(database), signal });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (more) => { stderr = (stderr + more).slice(0, 4000); });
  child.stdin.on('error', () => {}); // pg_restore stops reading once it has its list
  const ended = new Promise((resolve, reject) => {
    child.on('error', (err) => reject(err.code === 'ENOENT' ? new BackupError(`${name} is not installed on this server.`) : err));
    child.on('close', (code) => (code === 0 ? resolve() : reject(new BackupError(`${name} stopped: ${reason(stderr)}`))));
  });
  ended.catch(() => {}); // whoever waits for it hears of it
  return { child, ended };
}

/** The version of a tool: 18. */
async function version(name) {
  const { child, ended } = run(name, ['--version']);
  const [said] = await Promise.all([text(child.stdout), ended]);
  return Number(/(\d+)/.exec(said)?.[1]);
}

/** What to say when version `tool` of `name` cannot serve a database of version `server`; null when it can. */
function misfit(name, tool, server) {
  // From 17 on their files and settings are unknown to older servers: such a backup could not be put back where it came from.
  if (tool >= server && (tool < 17 || server >= 17)) return null;
  return `${name} ${tool} does not fit the database (${server}). Install the PostgreSQL ${server} tools on this computer.`;
}

/**
 * Opens a backup file and hands it to pg_restore. Resolves with what that printed, once the whole file has turned out to be what
 * was written; a file that is not throws, whatever pg_restore made of it.
 */
async function restore(file, key, args, options = {}) {
  const { child, ended } = run('pg_restore', args, options);
  const said = text(child.stdout);
  const closed = once(child, 'close').catch(() => {});
  try {
    await pipeline(fs.createReadStream(file), decrypt(key), async (plain) => {
      for await (const chunk of plain) {
        if (child.stdin.writable && !child.stdin.write(chunk)) await Promise.race([once(child.stdin, 'drain').catch(() => {}), closed]);
      }
      child.stdin.end();
    }, { signal: options.signal });
  } catch (err) {
    child.kill();
    throw err;
  }
  await ended;
  return said;
}

module.exports = { connection, run, version, misfit, restore };
