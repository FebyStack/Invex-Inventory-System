const { query } = require('../src/config/db');
const { withTransaction } = require('../src/utils/transaction');
const { rolesWith } = require('../src/utils/capabilities');
const sessionModel = require('./sessionModel');

// Browsers that want notifications (migration 023). A subscription belongs to the session it was made in: the database
// deletes it when that ends, and only open sessions are asked here, so signing out, disabling an account, removing a shared
// device or moving someone to another site counts at once.

/** The subscriptions whose owner matches: user_id (null on a shared device), role and location_id of `o`. */
const where = async (condition, values) => (await query(
  `SELECT b.id, b.endpoint, b.p256dh, b.auth FROM invex.push_subscriptions b
     JOIN (SELECT s.id, u.id AS user_id, COALESCE(u.role, 'staff') AS role, l.id AS location_id ${sessionModel.FROM}) o ON o.id = b.session_id
    WHERE ${condition} ORDER BY b.id`, values)).rows;

const ofUser = (userId) => where('o.user_id = $1', [userId]);

/** Who gets the restock notification of a site: its people and shared devices, and who works at every site. */
const forRestock = (locationId) => where('o.role = ANY($2) AND (o.location_id = $1 OR o.role = ANY($3))',
  [locationId, rolesWith('restock.alerts'), rolesWith('sites.all')]);

/** Everybody who has a capability, at any site. */
const ofCapability = (capability) => where('o.role = ANY($1)', [rolesWith(capability)]);

/** Keeps the subscription of a session: a browser has one, and a new one replaces it. */
const save = (sessionId, { endpoint, p256dh, auth }, userAgent) => withTransaction(async (client) => {
  await client.query('DELETE FROM invex.push_subscriptions WHERE session_id = $1 AND endpoint <> $2', [sessionId, endpoint]);
  await client.query(
    `INSERT INTO invex.push_subscriptions (session_id, endpoint, p256dh, auth, user_agent) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint) DO UPDATE SET session_id = EXCLUDED.session_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
       user_agent = EXCLUDED.user_agent, fail_count = 0, last_error = NULL`,
    [sessionId, endpoint, p256dh, auth, userAgent?.slice(0, 200) ?? null]);
});

const remove = (sessionId, endpoint) => query('DELETE FROM invex.push_subscriptions WHERE session_id = $1 AND endpoint = $2', [sessionId, endpoint]);
const removeById = (id) => query('DELETE FROM invex.push_subscriptions WHERE id = $1', [id]);

/** Notes how a message went: `error` is null, or a short code. */
const note = (id, error) => query(
  `UPDATE invex.push_subscriptions SET last_error = $2::text, fail_count = CASE WHEN $2::text IS NULL THEN 0 ELSE fail_count + 1 END,
          last_ok_at = CASE WHEN $2::text IS NULL THEN now() ELSE last_ok_at END WHERE id = $1`, [id, error?.slice(0, 100) ?? null]);

module.exports = { ofUser, forRestock, ofCapability, save, remove, removeById, note };
