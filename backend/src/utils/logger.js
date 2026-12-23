const { pool, actor } = require('../config/db');
const { describeError } = require('./describeError');

/**
 * Asynchronously logs an activity to the database without blocking the main request. The shared device it came from, if any,
 * is noted with it.
 * @param {number|null} userId - The ID of the user performing the action; null when a shared device does not know who.
 * @param {string} action - The action performed (e.g., 'LOGIN', 'LOGOUT', 'CREATE_PRODUCT').
 * @param {string} [entityType] - The type of entity affected (e.g., 'products', 'users').
 * @param {number} [entityId] - The ID of the affected entity.
 * @param {string} [details] - Additional details as a string or JSON stringified object.
 * @param {number} [locationId] - Optional location context for the activity.
 */
const logActivity = async (userId, action, entityType = null, entityId = null, details = null, locationId = null) => {
  const serializedDetails =
    details == null || typeof details === 'string' ? details : JSON.stringify(details);

  return pool
    .query(
      `INSERT INTO invex.activity_logs (user_id, action, entity_type, entity_id, details, location_id, device_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [userId, action, entityType, entityId, serializedDetails, locationId, actor.getStore()?.device_id ?? null]
    )
    .catch((err) => {
      console.error('❌ Failed to log activity:', describeError(err));
    });
};

module.exports = { logActivity };
