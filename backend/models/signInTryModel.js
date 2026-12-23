const { createHash } = require('node:crypto');
const { pool } = require('../src/config/db');

// Wrong sign-ins, counted in the database, so a restart forgets nothing. Two counts per network address, each over
// 15 minutes: for one account (nobody can lock a colleague out from another network), and for all accounts together
// (a whole clinic shares one address). Past either limit, that count waits 15 minutes.
const MAX_TRIES = 5;
const MAX_TRIES_PER_ADDRESS = 30;
const ANY_ACCOUNT = 'any';

/** What a try counts against: the account, however it was typed, or the typed name when no account has it. */
const accountKey = (user, typed) => (user ? `id:${user.id}` : `name:${typed.toLowerCase()}`);

const row = (account, ip) => [createHash('sha256').update(account).digest('hex'), ip];

/** Adds one try. Returns the seconds left to wait, or 0 when it is within `max`. */
async function add(account, ip, max) {
  const { rows: [{ tries, wait }] } = await pool.query(
    `INSERT INTO invex.sign_in_tries AS t (account_hash, ip) VALUES ($1, $2)
     ON CONFLICT (account_hash, ip) DO UPDATE SET
       tries = CASE WHEN t.reset_at <= now() THEN 1 ELSE LEAST(t.tries + 1, $3 + 1) END,
       reset_at = CASE WHEN t.reset_at <= now() OR t.tries + 1 = $3 THEN now() + INTERVAL '15 minutes' ELSE t.reset_at END
     RETURNING tries, CEIL(EXTRACT(EPOCH FROM reset_at - now()))::int AS wait`, [...row(account, ip), max]);
  return tries > max ? wait : 0;
}

const takeBack = (account, ip) => pool.query(
  'UPDATE invex.sign_in_tries SET tries = tries - 1 WHERE account_hash = $1 AND ip = $2 AND tries > 0', row(account, ip));

/**
 * Counts a try before the password is checked, so tries sent at the same moment cannot slip past a limit.
 * Returns the seconds left to wait, or 0 when this try may go ahead.
 */
async function count(account, ip) {
  const wait = await add(account, ip, MAX_TRIES);
  if (wait) return wait;
  const addressWait = await add(ANY_ACCOUNT, ip, MAX_TRIES_PER_ADDRESS);
  if (addressWait) await takeBack(account, ip); // its password was never checked
  return addressWait;
}

/** The password was right: forget the account's count, and every row that no longer counts. */
async function clear(account, ip) {
  await takeBack(ANY_ACCOUNT, ip);
  await pool.query(
    'DELETE FROM invex.sign_in_tries WHERE (account_hash = $1 AND ip = $2) OR reset_at <= now()', row(account, ip));
}

/** This account has a new password: tries of the old one count nowhere any more. What an address has to wait stays. */
const forget = (client, userId) => client.query('DELETE FROM invex.sign_in_tries WHERE account_hash = $1', [row(accountKey({ id: userId }))[0]]);

/** The password could not be checked (sign-in service down): that was not a wrong try. */
async function giveBack(account, ip) {
  await takeBack(account, ip);
  await takeBack(ANY_ACCOUNT, ip);
}

module.exports = { accountKey, count, clear, forget, giveBack };
