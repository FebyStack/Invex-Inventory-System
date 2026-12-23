const notificationModel = require('../models/notificationModel');
const notificationService = require('../services/notificationService');
const realtimeService = require('../services/realtimeService');
const { resolveLocationScope } = require('../middleware/roleMiddleware');
const { toId } = require('../src/utils/ids');

const siteOf = (req) => resolveLocationScope(req).locationId;

exports.list = async (req, res, next) => {
  try {
    const items = await notificationModel.listActive(req.user, siteOf(req));
    res.json({ success: true, count: items.length, data: items });
  } catch (err) {
    next(err);
  }
};

exports.markRead = async (req, res, next) => {
  try {
    const id = toId(req.params.id);
    const read = id && await notificationModel.markRead(req.user, siteOf(req), id);
    if (!read) return res.status(404).json({ success: false, message: 'Alert not found.' });
    realtimeService.sendTo(req.user.id, { type: 'notification:read', data: { id } });
    return res.json({ success: true });
  } catch (err) {
    return next(err);
  }
};

exports.markAllRead = async (req, res, next) => {
  try {
    await notificationModel.markAllRead(req.user, siteOf(req));
    realtimeService.sendTo(req.user.id, { type: 'notification:read-all' });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
};

// Manual scan trigger — useful for testing without waiting for the interval.
exports.triggerScan = async (req, res, next) => {
  try {
    const result = await notificationService.runScan({ silent: true });
    res.json({
      success: true,
      data: {
        active: result.findings.length,
        newlyCreated: result.newlyCreated.length,
        email: result.emailResult,
      },
    });
  } catch (err) {
    next(err);
  }
};
