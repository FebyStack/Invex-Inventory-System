const { withTransaction, HttpError } = require('./transaction');

// PostgreSQL error codes the procedures raise on purpose, as HTTP statuses.
const STATUS = {
  P0001: 400, // RAISE EXCEPTION
  P0002: 404, // RAISE ... USING ERRCODE = 'P0002': the row the procedure was asked about does not exist
  23514: 400, // CHECK constraint
  23503: 409, // foreign key: the referenced row does not exist
  55006: 409, // RAISE ... USING ERRCODE = '55006': the product is still in use
};
// A constraint's own message is database text; only what the procedures raise themselves is shown.
const CONSTRAINT = { 23514: 'That value is not allowed.', 23503: 'Something chosen here no longer exists.' };
const messageFor = (err) => {
  if (CONSTRAINT[err.code]) return CONSTRAINT[err.code];
  if (err.message.includes('soft-deleted record')) return 'That item was deleted. Choose another one.';
  return err.message.replace(/\blocation/g, 'site'); // the procedures say "location"; the app says "site"
};
const asHttp = (err) => (STATUS[err.code] ? new HttpError(STATUS[err.code], messageFor(err), err.code === '55006' ? { code: 'PRODUCT_IN_USE' } : {}) : err);

/**
 * CALL one stored procedure on `client`, inside the caller's transaction, and return its INOUT values,
 * e.g. `{ p_adjustment_id: 7 }`. `name` must be a hard-coded procedure name, never text from a request.
 * A refusal is thrown as an HttpError carrying the database's message (which rolls withTransaction back).
 */
async function call(client, name, params = []) {
  try {
    const marks = params.map((_, i) => `$${i + 1}`).join(', ');
    const { rows } = await client.query(`CALL invex.${name}(${marks})`, params);
    return rows[0] || {};
  } catch (err) {
    throw asHttp(err);
  }
}

/** The same in a transaction of its own. */
const callProcedure = (name, params) => withTransaction((client) => call(client, name, params));

module.exports = { callProcedure, call };
