const { query } = require('../src/config/db');
const { HttpError } = require('../src/utils/transaction');

const LIST = `COALESCE((SELECT json_agg(json_build_object('id', b.id, 'code', b.code, 'pack_size', b.pack_size) ORDER BY b.id)
                          FROM invex.product_barcodes b WHERE b.product_id = p.id), '[]')`;

/**
 * Makes `barcodes` (from readBarcodes) the product's whole list: a missing code is removed, a pack_size that was not sent
 * stays. 409 BARCODE_TAKEN when another product has one of them, unless it is `shared`: the admin says that both have it.
 * Call it under productModel.lockCatalog.
 */
async function replace(client, productId, barcodes, userId) {
  const codes = barcodes.map((b) => b.code);
  const { rows: found } = await client.query(
    `SELECT b.id, b.code, b.pack_size, b.product_id, p.name, p.strength
       FROM invex.product_barcodes b JOIN invex.products p ON p.id = b.product_id
      WHERE b.code = ANY($1::text[]) OR b.product_id = $2 ORDER BY b.id`, [codes, productId]);
  const current = new Map(found.filter((b) => b.product_id === productId).map((b) => [b.code, b]));
  for (const { code, shared, item } of barcodes) {
    const owners = shared || current.has(code) ? [] : found.filter((b) => b.code === code);
    if (!owners.length) continue;
    const [{ product_id, name, strength }] = owners;
    throw new HttpError(409, `Barcode ${code} already belongs to ${owners.map((p) => [p.name, p.strength].filter(Boolean).join(' ')).join(' and ')}.`,
      { code: 'BARCODE_TAKEN', barcode: code, item, product_id, name, strength, products: owners.map((p) => ({ id: p.product_id, name: p.name, strength: p.strength })) });
  }
  await client.query('DELETE FROM invex.product_barcodes WHERE product_id = $1 AND code <> ALL($2::text[])', [productId, codes]);
  for (const { code, pack_size } of barcodes) {
    const own = current.get(code);
    if (!own) {
      await client.query('INSERT INTO invex.product_barcodes (product_id, code, pack_size, created_by) VALUES ($1, $2, $3, $4)',
        [productId, code, pack_size ?? null, userId]);
    } else if (pack_size !== undefined && pack_size !== own.pack_size) {
      await client.query('UPDATE invex.product_barcodes SET pack_size = $2 WHERE id = $1', [own.id, pack_size]);
    }
  }
}

/** The barcodes with this code (as parseCode gives it), one for every product that has it: [{ id, code, pack_size, product_id }]. */
const find = async (code) => (await query(
  `SELECT b.id, b.code, b.pack_size, b.product_id FROM invex.product_barcodes b JOIN invex.active_products p ON p.id = b.product_id
    WHERE b.code = $1 ORDER BY b.id`, [code])).rows;

/** Locks one barcode of a product that is not deleted: { id, code, pack_size }, or undefined. */
const lock = async (client, id, productId) => (await client.query(
  `SELECT b.id, b.code, b.pack_size FROM invex.product_barcodes b JOIN invex.active_products p ON p.id = b.product_id
    WHERE b.id = $1 AND b.product_id = $2 FOR UPDATE OF b`, [id, productId])).rows[0];

const setPackSize = async (client, id, packSize) => (await client.query(
  'UPDATE invex.product_barcodes SET pack_size = $2 WHERE id = $1 RETURNING id, code, pack_size', [id, packSize])).rows[0];

module.exports = { LIST, replace, find, lock, setPackSize };
