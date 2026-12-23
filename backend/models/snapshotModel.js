const { query } = require('../src/config/db');
const photoModel = require('./productPhotoModel');
const barcodeModel = require('./productBarcodeModel');

/**
 * What a device keeps to work without a connection: { site, products, sites, restock_orders, labels }, or null when the site is gone. One
 * statement, so stock and lots belong together. Never prices, suppliers, people, or how much another site has.
 * Labels: the boxes here and those nobody received yet. With `productId` only that product.
 */
const read = async (locationId, productId = null) => {
  const { rows: [{ site, ...rest }] } = await query(
    `SELECT (SELECT json_build_object('id', id, 'name', name) FROM invex.active_locations WHERE id = $1) AS site,
            (SELECT COALESCE(json_agg(json_build_object('id', id, 'name', name) ORDER BY name, id), '[]') FROM invex.active_locations) AS sites,
            (SELECT COALESCE(json_agg(json_build_object(
                      'id', p.id, 'name', p.name, 'strength', p.strength, 'form', p.form, 'maker', p.maker,
                      'is_controlled', p.is_controlled, 'photo_version', photo.version, 'barcodes', ${barcodeModel.LIST},
                      'sku', p.sku, 'unit_of_measure', p.unit_of_measure, 'track_expiry', p.track_expiry,
                      'low_level', COALESCE(s.low_level, 0), 'fill_level', COALESCE(s.fill_level, 0), 'on_hand', COALESCE(s.quantity, 0), 'lots', COALESCE(b.lots, '[]')) ORDER BY p.name, p.id), '[]')
               FROM invex.active_products p
               ${photoModel.JOIN}
               LEFT JOIN invex.product_stock s ON s.product_id = p.id AND s.location_id = $1
               LEFT JOIN (SELECT product_id, json_agg(json_build_object('id', id, 'lot', batch_no, 'expiry', expiry_date, 'quantity', quantity)
                                                      ORDER BY expiry_date, id) AS lots
                            FROM invex.product_batches WHERE location_id = $1 AND NOT is_deleted AND quantity > 0
                           GROUP BY product_id) b ON b.product_id = p.id
              WHERE $2::int IS NULL OR p.id = $2) AS products,
            (SELECT COALESCE(json_agg(json_build_object('id', id, 'product_id', product_id, 'quantity', quantity, 'received', received,
                                                        'expected_date', expected_date, 'ordered_at', ordered_at) ORDER BY ordered_at, id), '[]')
               FROM invex.restock_orders WHERE location_id = $1 AND status = 'open' AND ($2::int IS NULL OR product_id = $2)) AS restock_orders,
            (SELECT COALESCE(json_agg(json_build_object('code', x.code, 'product_id', x.product_id, 'pieces', x.pieces, 'pieces_left', x.pieces_left,
                                                        'lot', COALESCE(b.batch_no, x.lot), 'expiry', COALESCE(b.expiry_date, x.expiry), 'status', x.status) ORDER BY x.id), '[]')
               FROM invex.box_labels x LEFT JOIN invex.product_batches b ON b.id = x.batch_id
              WHERE (x.status = 'printed' OR (x.status = 'in_stock' AND x.location_id = $1)) AND ($2::int IS NULL OR x.product_id = $2)) AS labels`, [locationId, productId]);
  return site && { site, ...rest };
};

module.exports = { read };
