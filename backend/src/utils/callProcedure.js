const { withTransaction, HttpError } = require('./transaction');

// PostgreSQL error codes the procedures raise on purpose, as HTTP statuses.
const STATUS = {
  P0001: 400, // RAISE EXCEPTION
  23514: 400, // CHECK constraint
  23503: 409, // foreign key: the referenced row does not exist
};

/**
 * Run one stored procedure in its own transaction and return its INOUT values, e.g. `{ p_transfer_id: 7 }`.
 * `name` must be a hard-coded procedure name, never text from a request.
 * `before(client)` runs first in the same transaction (e.g. stockModel.ensureLocationSku).
 * A refusal comes back as an HttpError carrying the database's message; everything the procedure did is undone.
 */
async function callProcedure(name, params = [], { before } = {}) {
  try {
    return await withTransaction(async (client) => {
      if (before) await before(client);
      const marks = params.map((_, i) => `$${i + 1}`).join(', ');
      const { rows } = await client.query(`CALL invex.${name}(${marks})`, params);
      return rows[0] || {};
    });
  } catch (err) {
    if (STATUS[err.code]) throw new HttpError(STATUS[err.code], err.message);
    throw err;
  }
}

module.exports = { callProcedure };
