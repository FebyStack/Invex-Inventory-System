const { can } = require('../src/utils/capabilities');

/** Someone who works at one site can do nothing until an admin assigns it: say so instead of showing empty data. */
const requireAssignedLocation = (req, res, next) => {
  if (can(req.user.role, 'sites.all') || req.user.location_id != null) return next();
  return res.status(403).json({
    success: false,
    code: 'NO_LOCATION_ASSIGNMENT',
    message: 'Your account has no site yet. Ask an admin to assign one.',
  });
};

/**
 * Which site a request works on. `requestedRaw` is the location_id the client sent, if any.
 *   with `sites.all`  → the requested site, or null for every site
 *   without           → always the person's own site; asking for another one gives `ok: false`
 */
function resolveLocationScope(req, requestedRaw) {
  const requested = requestedRaw === undefined || requestedRaw === null || requestedRaw === ''
    ? null
    : parseInt(requestedRaw, 10);

  if (can(req.user.role, 'sites.all')) {
    return { ok: true, locationId: Number.isInteger(requested) ? requested : null };
  }

  const own = req.user.location_id;
  if (own == null || (Number.isInteger(requested) && requested !== own)) return { ok: false };
  return { ok: true, locationId: own };
}

module.exports = { requireAssignedLocation, resolveLocationScope };
