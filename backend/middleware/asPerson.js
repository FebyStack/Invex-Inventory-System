const { confirm } = require('../services/pinService');
const { actor } = require('../src/config/db');

/**
 * On a shared device the rest of the request runs as the person whose PIN came with it (`who` in the body). Goes after
 * the body parser and before requireCan. `about(req)` is what the PIN has to be given for, e.g. `undo:stock_out:12`, and
 * `contents(req)` what the person saw of it, as a list.
 */
const asPerson = (about, contents) => async (req, res, next) => {
  try {
    req.user = await confirm(req.user, req.body?.who, about(req), contents(req));
  } catch (err) {
    return next(err);
  }
  if (!req.user.device) return next();
  return actor.run({ user_id: req.user.id, device_id: req.user.device.id }, next);
};

module.exports = { asPerson };
