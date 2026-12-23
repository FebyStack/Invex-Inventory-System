const { query } = require('../src/config/db');
const { can, rolesWith } = require('../src/utils/capabilities');

/**
 * Upsert a notification on its dedup_key.
 * Returns { row, created } — `created: true` only when this insert produced
 * a brand-new row (not a duplicate of one that is still true). The scanner uses
 * `created` to decide whether to email.
 */
async function upsertNotification(n, db = { query }) {
  const result = await db.query(
    `
    INSERT INTO invex.notifications
      (type, severity, dedup_key, title, body, link, location_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    ON CONFLICT (dedup_key) DO UPDATE
      SET title = EXCLUDED.title,
          body = EXCLUDED.body,
          severity = EXCLUDED.severity,
          link = EXCLUDED.link,
          location_id = EXCLUDED.location_id,
          updated_at = CURRENT_TIMESTAMP
    RETURNING *,
      (xmax = 0) AS inserted
    `,
    [n.type, n.severity || 'warning', n.dedup_key, n.title, n.body, n.link, n.location_id]
  );
  const row = result.rows[0];
  return { row, created: row.inserted === true };
}

/** Puts an alert back in everybody's bell, as new. Returns what the bell shows. */
async function remind(client, n) {
  const { row: { id } } = await upsertNotification(n, client);
  await client.query('DELETE FROM invex.notification_reads WHERE notification_id = $1', [id]);
  return (await client.query(
    `UPDATE invex.notifications SET created_at = CURRENT_TIMESTAMP WHERE id = $1
     RETURNING id, type, severity, title, body, link, location_id, created_at`, [id])).rows[0];
}

/** Another number in an alert that is there, read or not. */
const retitle = (key, title) => query('UPDATE invex.notifications SET title = $2 WHERE dedup_key = $1 AND title <> $2', [key, title]);

/** Closes one alert, by its key. Returns the ids that left the bell. */
const resolve = async (key) => (await query(
  `UPDATE invex.notifications SET dedup_key = 'resolved:' || id, updated_at = CURRENT_TIMESTAMP WHERE dedup_key = $1 RETURNING id`, [key])).rows.map((r) => r.id);

/**
 * Close every alert whose problem is gone (`activeKeys` = the dedup keys the scan just found): it leaves the bell, the
 * row stays as history, and its dedup_key is freed so the same problem coming back is a new alert. Returns their ids and sites.
 * Some are not found by the scan: a restock alert stays as long as its site has something to order, one of a transfer until that
 * is received or cancelled, that it does not come for a week, wrong PINs until read, a failed backup until the next good one.
 */
async function resolveMissing(activeKeys) {
  const result = await query(
    `UPDATE invex.notifications SET dedup_key = 'resolved:' || id, updated_at = CURRENT_TIMESTAMP
      WHERE dedup_key <> ALL($1::text[]) AND dedup_key NOT LIKE 'resolved:%'
        AND type NOT IN ('WRONG_PINS', 'BACKUP') AND (type <> 'RESTOCK' OR NOT EXISTS (SELECT 1 FROM invex.fn_restock(location_id) r WHERE r.state <> 'ordered'))
        AND (type <> 'TRANSFER' OR NOT EXISTS (
          SELECT 1 FROM invex.transfers t WHERE (t.status = 'in_transit' AND dedup_key = 'TRANSFER:' || t.id || ':' || location_id)
             OR (t.stopped_at > now() - INTERVAL '7 days' AND dedup_key = 'TRANSFER:' || t.id || ':stopped')))
      RETURNING id, location_id`,
    [activeKeys]
  );
  return result.rows;
}

// These are only for who has the capability; the others are for everyone at the site.
const ONLY_FOR = { RESTOCK: 'restock.alerts', TRANSFER: 'restock.alerts', WRONG_PINS: 'users.staff', BACKUP: 'system.view' };

// What `$1` (a person's id) has not read yet. `$2` keeps to one site's alerts, null means every site; `$3` are the types that are
// not for this person.
const UNREAD = `n.dedup_key NOT LIKE 'resolved:%' AND ($2::int IS NULL OR n.location_id = $2) AND n.type <> ALL($3::text[])
     AND NOT EXISTS (SELECT 1 FROM invex.notification_reads r WHERE r.notification_id = n.id AND r.user_id = $1)`;
const reader = (user, locationId) => [user.id, locationId, Object.keys(ONLY_FOR).filter((type) => !can(user.role, ONLY_FOR[type]))];

async function listActive(user, locationId, limit = 50) {
  const result = await query(
    `SELECT n.id, n.type, n.severity, n.dedup_key, n.title, n.body, n.link, n.location_id,
            n.email_sent, n.email_sent_at, n.created_at, n.updated_at
     FROM invex.notifications n
     WHERE ${UNREAD}
     ORDER BY
       CASE n.severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,
       n.created_at DESC
     LIMIT $4`,
    [...reader(user, locationId), limit]
  );
  return result.rows;
}

/** Marks one alert read for this person. False when there is none with that id at the site. */
async function markRead(user, locationId, id) {
  const { rowCount } = await query(
    'SELECT 1 FROM invex.notifications WHERE id = $1 AND ($2::int IS NULL OR location_id = $2)', [id, locationId]);
  if (!rowCount) return false;
  await query('INSERT INTO invex.notification_reads (notification_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, user.id]);
  return true;
}

async function markAllRead(user, locationId) {
  await query(
    `INSERT INTO invex.notification_reads (notification_id, user_id) SELECT n.id, $1 FROM invex.notifications n WHERE ${UNREAD}
     ON CONFLICT DO NOTHING`, reader(user, locationId));
}

async function markEmailSent(ids) {
  if (!ids.length) return;
  await query(
    `UPDATE invex.notifications
     SET email_sent = TRUE, email_sent_at = CURRENT_TIMESTAMP
     WHERE id = ANY($1::int[])`,
    [ids]
  );
}

async function getAdminEmails() {
  const result = await query(
    `SELECT email, full_name FROM invex.users
     WHERE role = ANY($1) AND is_deleted = FALSE AND disabled_at IS NULL AND email IS NOT NULL AND email <> ''`,
    [rolesWith('sites.all')]
  );
  return result.rows;
}

module.exports = {
  upsertNotification,
  remind,
  retitle,
  resolve,
  resolveMissing,
  listActive,
  markRead,
  markAllRead,
  markEmailSent,
  getAdminEmails,
};
