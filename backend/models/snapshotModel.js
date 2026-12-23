const { query } = require('../src/config/db');
const photoModel = require('./productPhotoModel');
const barcodeModel = require('./productBarcodeModel');

/**
 * What a device keeps to work without a connection: { site, products, sites }, or null when the site is gone. One
 * statement, so stock and lots belong together. Never prices, suppliers, people, or how much another site has.
 * With `productId` only that product.
 */
const read = async (locationId, productId = null) => {
  const { rows: [{ site, products, sites }] } = await query(
    `SELECT (SELECT json_build_object('id', id, 'name', name) FROM invex.active_locations WHERE id = $1) AS site,
            (SELECT COALESCE(json_agg(json_build_object('id', id, 'name', name) ORDER BY name, id), '[]') FROM invex.active_locations) AS sites,
            (SELECT COALESCE(json_agg(json_build_object(
                      'id', p.id, 'name', p.name, 'strength', p.strength, 'form', p.form, 'maker', p.maker,
                      'is_controlled', p.is_controlled, 'photo_version', photo.version, 'barcodes', ${barcodeModel.LIST},
                      'sku', p.sku, 'unit_of_measure', p.unit_of_measure, 'track_expiry', p.track_expiry,
                      'low', p.reorder_level, 'on_hand', COALESCE(s.quantity, 0), 'lots', COALESCE(b.lots, '[]')) ORDER BY p.name, p.id), '[]')
               FROM invex.active_products p
               ${photoModel.JOIN}
               LEFT JOIN invex.product_stock s ON s.product_id = p.id AND s.location_id = $1
               LEFT JOIN (SELECT product_id, json_agg(json_build_object('id', id, 'lot', batch_no, 'expiry', expiry_date, 'quantity', quantity)
                                                      ORDER BY expiry_date, id) AS lots
                            FROM invex.product_batches WHERE location_id = $1 AND NOT is_deleted AND quantity > 0
                           GROUP BY product_id) b ON b.product_id = p.id
              WHERE $2::int IS NULL OR p.id = $2) AS products`, [locationId, productId]);
  return site && { site, products, sites };
};

module.exports = { read };
