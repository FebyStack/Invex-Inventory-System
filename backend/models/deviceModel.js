const { query } = require('../src/config/db');
const sessionModel = require('./sessionModel');

// iPads that several people use (migration 022): signed in as the device, at one site, until an admin removes it.

/** A new one never ran the app from before 024 (mayBeOld). */
const create = async (client, { name, location_id, created_by }) => (await client.query(
  `INSERT INTO invex.devices (name, location_id, created_by, pin_contents_since)
   SELECT $1, id, $3, now() FROM invex.active_locations WHERE id = $2 RETURNING id, name, location_id, created_at`, [name, location_id, created_by])).rows[0];

/** Those in use. `waiting` is how many records it still held when it last synced. `unconfirmed`: see sessionModel. */
const list = async (client = { query }) => (await client.query(
  `SELECT d.id, d.name, d.location_id, l.name AS location_name, COALESCE(NULLIF(u.full_name, ''), u.username) AS created_by, d.created_at,
          d.last_seen_at, s.waiting, COALESCE(${sessionModel.UNCONFIRMED}, FALSE) AS unconfirmed
     FROM invex.devices d
     JOIN invex.locations l ON l.id = d.location_id
     JOIN invex.users u ON u.id = d.created_by
     LEFT JOIN invex.sessions s ON s.device_id = d.id AND (s.ended_at IS NULL OR ${sessionModel.UNCONFIRMED})
    WHERE d.revoked_at IS NULL ORDER BY l.name, d.name, d.id`)).rows;

/** Removed ones too: what they left behind can still be handed over. */
const exists = async (id) => (await query('SELECT 1 FROM invex.devices WHERE id = $1', [id])).rowCount > 0;

/** Until it sent a PIN sealed with the contents (024), it may still run the app from before that. */
const mayBeOld = async (id) => (await query('SELECT 1 FROM invex.devices WHERE id = $1 AND pin_contents_since IS NULL', [id])).rowCount > 0;
const isNew = (id) => query('UPDATE invex.devices SET pin_contents_since = now() WHERE id = $1 AND pin_contents_since IS NULL', [id]);

/** After a restore: this one is still in use. Gives { name, location_id }, or undefined when it does not wait for that. */
const confirm = async (id, client = { query }) => (await client.query(
  `UPDATE invex.sessions s SET ended_at = NULL FROM invex.devices d
    WHERE d.id = s.device_id AND d.id = $1 AND d.revoked_at IS NULL AND ${sessionModel.UNCONFIRMED} RETURNING d.name, d.location_id`, [id])).rows[0];

/** Removes a device and ends its session: { name, location_id, ended: [session ids] }, or undefined when it was not in use. */
const revoke = async (client, id) => {
  const { rows: [device] } = await client.query(
    'UPDATE invex.devices SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING name, location_id', [id]);
  return device && { ...device, ended: await sessionModel.endDevice(id, client) };
};

module.exports = { create, list, exists, mayBeOld, isNew, confirm, revoke };
