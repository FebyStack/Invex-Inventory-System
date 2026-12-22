const { can } = require('../src/utils/capabilities');
const { siteId } = require('../src/utils/ids');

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
 * Something that is not a site id throws 400 INVALID_SITE. Use the returned `locationId` from here on, never the raw value.
 */
function resolveLocationScope(req, requestedRaw) {
  const requested = siteId(requestedRaw);
  if (can(req.user.role, 'sites.all')) return { ok: true, locationId: requested };

  const own = req.user.location_id;
  if (own == null || (requested && requested !== own)) return { ok: false };
  return { ok: true, locationId: own };
}

module.exports = { requireAssignedLocation, resolveLocationScope };
