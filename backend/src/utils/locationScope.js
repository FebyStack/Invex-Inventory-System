const { can } = require('./capabilities');
const { resolveLocationScope } = require('../../middleware/roleMiddleware');

/**
 * The site a request works on: `{ locationId }` (null = every site), or null after answering 403.
 *
 *   const scope = scopeLocation(req, res, req.query.location_id);
 *   if (!scope) return; // response already sent
 *
 * `requested` is passed separately because it may come from the query, the body or another field.
 */
function scopeLocation(req, res, requested) {
  const scope = resolveLocationScope(req, requested);
  if (scope.ok) return scope;
  res.status(403).json({ success: false, code: 'LOCATION_FORBIDDEN', message: 'You can only work at your own site.' });
  return null;
}

/** May this person see a record that belongs to these sites (one, or both sides of a transfer)? If not, answer 404. */
const seesSite = (user, ...locationIds) => can(user.role, 'sites.all') || locationIds.includes(user.location_id);

module.exports = { scopeLocation, seesSite };
