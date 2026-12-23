const SITE_KEY = /(^|_)location_id$/;

/**
 * Reads every site number a client sends (`location_id`, `from_location_id`, ...; body or query) one way, before any route:
 * digits only, turned into a number. Anything else is 400 INVALID_SITE; an empty one still means "none".
 * PostgreSQL reads '1_0' as 10 where parseInt reads 1, so a check on one and a query with the other can mean two sites.
 */
function siteIds(req, res, next) {
  for (const input of [req.query, req.body]) {
    for (const key of Object.keys(input || {}).filter((name) => SITE_KEY.test(name))) {
      const raw = input[key];
      if (raw === undefined || raw === null || raw === '') continue;
      const id = typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw)) ? Number(raw) : 0;
      if (!Number.isInteger(id) || id < 1 || id > 2147483647) {
        return res.status(400).json({ success: false, code: 'INVALID_SITE', message: 'Choose a valid site.' });
      }
      input[key] = id;
    }
  }
  next();
}

module.exports = { siteIds };
