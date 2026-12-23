const { query } = require('../src/config/db');

// Photos of products. They are saved here and nowhere else.

const VERSION = (time) => `(extract(epoch FROM ${time}) * 1000000)::bigint::text`;

/** For lists: a product's photo_version (changes with every new photo) and whether it has both. Join as `photo`. */
const JOIN = `LEFT JOIN (SELECT product_id, count(*) = 2 AS has_both, ${VERSION('max(updated_at)')} AS version
                           FROM invex.product_photos GROUP BY product_id) photo ON photo.product_id = p.id`;

/** Saves the sides given, { front: { image, thumb } }; the other side stays as it is. */
async function save(client, productId, photos, userId) {
  for (const [side, { image, thumb }] of Object.entries(photos)) {
    await client.query(
      `INSERT INTO invex.product_photos (product_id, side, image, thumb, updated_by) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (product_id, side) DO UPDATE
       SET image = EXCLUDED.image, thumb = EXCLUDED.thumb, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`,
      [productId, side, image, thumb, userId]);
  }
}

/** One photo of a product that is not deleted: { bytes, version }, or undefined. */
const find = async (productId, side, small) => (await query(
  `SELECT f.${small ? 'thumb' : 'image'} AS bytes, ${VERSION('f.updated_at')} AS version
     FROM invex.product_photos f JOIN invex.active_products p ON p.id = f.product_id
    WHERE f.product_id = $1 AND f.side = $2`, [productId, side])).rows[0];

module.exports = { JOIN, save, find };
