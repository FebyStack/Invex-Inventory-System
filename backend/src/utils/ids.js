const { HttpError } = require('./transaction');

/**
 * An id as a number: a positive whole number, or a string of digits only, that fits the database. Anything else is null.
 * Check and use this value, never the raw one: PostgreSQL reads '1_0' as 10 where parseInt reads 1, so a check on one
 * and a query with the other can mean two different records.
 */
function toId(raw) {
  const id = typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw)) ? Number(raw) : 0;
  return Number.isInteger(id) && id > 0 && id <= 2147483647 ? id : null;
}

/** The site id a client sent, or null when it sent none. Anything that is not an id is refused. */
function siteId(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const id = toId(raw);
  if (!id) throw new HttpError(400, 'Choose a valid site.', { code: 'INVALID_SITE' });
  return id;
}

module.exports = { toId, siteId };
