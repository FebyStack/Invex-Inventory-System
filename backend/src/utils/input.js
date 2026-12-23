const { HttpError } = require('./transaction');
const { toId } = require('./ids');

// Checks for what a client sends, so a bad value is a 400 with a message to show, never a database error.

const MAX_INT = 2147483647;
const empty = (raw) => raw === undefined || raw === null || raw === '';

/** A required id of a `label` ('product'). See toId() for what counts. */
function requireId(raw, label) {
  const id = toId(raw);
  if (!id) throw new HttpError(400, `Choose a valid ${label}.`);
  return id;
}

/** An id that may be left out: null then. */
const optionalId = (raw, label) => (empty(raw) ? null : requireId(raw, label));

/** A whole number from `min` up: a number, or a string of digits. */
function wholeNumber(raw, label, min = 0) {
  const n = typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw)) ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < min) throw new HttpError(400, `${label} must be a whole number, ${min} or more.`);
  if (n > MAX_INT) throw new HttpError(400, `${label} is too large.`);
  return n;
}

const MAX_PRICE = 99999999.99; // DECIMAL(10, 2)

/** A price: 0 or more, and it fits the database. */
function price(raw) {
  const n = typeof raw === 'number' || (typeof raw === 'string' && raw.trim()) ? Number(raw) : NaN;
  if (!(n >= 0 && n <= MAX_PRICE)) throw new HttpError(400, `The price must be a number from 0 to ${MAX_PRICE}.`);
  return n;
}

/** A switch: true or false, nothing that only looks like it. */
function yesNo(raw, label) {
  if (typeof raw !== 'boolean') throw new HttpError(400, `${label} must be true or false.`);
  return raw;
}

/**
 * Text fields of a request body that were sent: each must be text that fits its column.
 * `limits` is { field: most characters }.
 */
function checkText(body, limits) {
  for (const [field, max] of Object.entries(limits)) {
    const value = body[field];
    if (value === undefined || value === null) continue;
    const label = field.replace(/_/g, ' ');
    if (typeof value !== 'string') throw new HttpError(400, `The ${label} must be text.`);
    if (value.trim().length > max) throw new HttpError(400, `The ${label} can have at most ${max} characters.`);
  }
}

/** A real day of this century: '2028-02-29'. */
const isDate = (value) => typeof value === 'string' && /^20\d\d-\d\d-\d\d$/.test(value)
  && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);

/** Text without the characters no file may hold: Excel cannot open one that has them. A line break and a tab stay. */
const printable = (text) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|\p{Cs}/gu, '');

/** Text for a LIKE pattern: its own % and _ are ordinary characters. */
const escapeLike = (text) => text.replace(/[\\%_]/g, '\\$&');

module.exports = { printable, escapeLike, isDate, MAX_INT, MAX_PRICE, empty, requireId, optionalId, wholeNumber, price, yesNo, checkText };
