const { query } = require('../src/config/db');
const { rolesWith } = require('../src/utils/capabilities');

/**
 * Upsert a notification on its dedup_key.
 * Returns { row, created } — `created: true` only when this insert produced
 * a brand-new row (not an existing-unread duplicate). The scanner uses
 * `created` to decide whether to email.
 */
async function upsertNotification(n) {
  const result = await query(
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

/**
 * Close every alert whose problem is gone (`activeKeys` = the dedup keys the scan just found): it leaves the bell, the
 * row stays as history, and its dedup_key is freed so the same problem coming back is a new alert.
 * Returns the ids that were still unread.
 */
async function resolveMissing(activeKeys) {
  const result = await query(
    `WITH gone AS (
       SELECT id, is_read FROM invex.notifications
        WHERE dedup_key <> ALL($1::text[]) AND dedup_key NOT LIKE 'resolved:%'
          FOR UPDATE
     )
     UPDATE invex.notifications n
        SET is_read = TRUE, dedup_key = 'resolved:' || n.id, updated_at = CURRENT_TIMESTAMP
       FROM gone WHERE n.id = gone.id
     RETURNING n.id, gone.is_read AS was_read`,
    [activeKeys]
  );
  return result.rows.filter((r) => !r.was_read).map((r) => r.id);
}

// `locationId` keeps to one site's alerts; null means every site.
const AT_SITE = '($1::int IS NULL OR location_id = $1)';

async function listActive(locationId, limit = 50) {
  const result = await query(
    `SELECT id, type, severity, dedup_key, title, body, link, location_id, is_read,
            email_sent, email_sent_at, created_at, updated_at
     FROM invex.notifications
     WHERE is_read = FALSE AND ${AT_SITE}
     ORDER BY
       CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,
       created_at DESC
     LIMIT $2`,
    [locationId, limit]
  );
  return result.rows;
}

/** Marks one alert read. Returns it, or undefined when there is none with that id at the site. */
async function markRead(locationId, id) {
  const result = await query(
    `UPDATE invex.notifications SET is_read = TRUE, updated_at = CURRENT_TIMESTAMP
     WHERE id = $2 AND ${AT_SITE} RETURNING id, location_id`,
    [locationId, id]
  );
  return result.rows[0];
}

async function markAllRead(locationId) {
  await query(
    `UPDATE invex.notifications SET is_read = TRUE, updated_at = CURRENT_TIMESTAMP WHERE is_read = FALSE AND ${AT_SITE}`,
    [locationId]
  );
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
  resolveMissing,
  listActive,
  markRead,
  markAllRead,
  markEmailSent,
  getAdminEmails,
};
