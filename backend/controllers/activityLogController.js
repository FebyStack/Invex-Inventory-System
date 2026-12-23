const activityLogModel = require('../models/activityLogModel');
const { scopeLocation } = require('../src/utils/locationScope');
const { nameOf } = require('../src/utils/actionNames');

/**
 * GET /api/activity-logs
 * Admin-only. Returns a paginated, filtered list of activity log entries.
 * Query params: user_id, action, entity_type, location_id, start_date, end_date,
 *               search, limit, offset.
 */
exports.list = async (req, res, next) => {
  try {
    const scope = scopeLocation(req, res, req.query.location_id);
    if (!scope) return;
    const rows = await activityLogModel.getAll({
      user_id: req.query.user_id ? parseInt(req.query.user_id, 10) : undefined,
      action: req.query.action || undefined,
      entity_type: req.query.entity_type || undefined,
      location_id: scope.locationId,
      start_date: req.query.start_date || undefined,
      end_date: req.query.end_date || undefined,
      search: req.query.search || undefined,
      limit: req.query.limit,
      offset: req.query.offset,
    });
    return res.json({ success: true, count: rows.length, data: rows.map((row) => ({ ...row, action_label: nameOf(row.action) })) });
  } catch (err) {
    return next(err);
  }
};

/**
 * GET /api/activity-logs/facets
 * Returns the distinct action names and entity types present in the log table,
 * so the UI can render filter dropdowns without hard-coding. `action_labels` has what to call each action.
 */
exports.facets = async (req, res, next) => {
  try {
    const data = await activityLogModel.getFacets();
    return res.json({ success: true, data: { ...data, action_labels: Object.fromEntries(data.actions.map((action) => [action, nameOf(action)])) } });
  } catch (err) {
    return next(err);
  }
};
