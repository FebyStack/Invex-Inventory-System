const systemService = require('../services/systemService');
const backupService = require('../services/backupService');
const { logActivity } = require('../src/utils/logger');

/** GET /api/system/health */
exports.health = async (req, res) => res.json({ success: true, data: await systemService.health() });

/** POST /api/system/backup: starts one and answers at once; GET /health says how it goes. */
exports.backup = async (req, res) => {
  const { run } = await backupService.now(req.user.id);
  void logActivity(req.user.id, 'BACKUP_NOW', 'backup_runs', run.id);
  return res.status(202).json({ success: true, data: run });
};
