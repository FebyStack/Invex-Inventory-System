const { query } = require('../src/config/db');
const { ALSO_SENT } = require('./transferModel');
const photoModel = require('./productPhotoModel');
const barcodeModel = require('./productBarcodeModel');

/**
 * What a device keeps to work without a connection: { site, products, sites, restock_orders, transfers, labels, counts }, or null when the site is gone. One
 * statement, so stock and lots belong together. Never prices, suppliers, people, or how much another site has.
 * Labels: the boxes here, those nobody received yet, and those on their way here. Transfers: to receive here, without how much was
 * sent (nor how much is in those boxes), and requests this site can send. Counts: what the site counts today; how much there is of
 * those nobody counted yet is null, for everybody. With `productId` only that product, with its numbers (for a scan).
 */
const read = async (locationId, productId = null) => {
  const { rows: [{ site, ...rest }] } = await query(
    `SELECT (SELECT json_build_object('id', id, 'name', name) FROM invex.active_locations WHERE id = $1) AS site,
            (SELECT COALESCE(json_agg(json_build_object('id', id, 'name', name) ORDER BY name, id), '[]') FROM invex.active_locations) AS sites,
            (SELECT COALESCE(json_agg(json_build_object(
                      'id', p.id, 'name', p.name, 'strength', p.strength, 'form', p.form, 'maker', p.maker,
                      'is_controlled', p.is_controlled, 'photo_version', photo.version, 'barcodes', ${barcodeModel.LIST},
                      'sku', p.sku, 'unit_of_measure', p.unit_of_measure, 'track_expiry', p.track_expiry,
                      'low_level', COALESCE(s.low_level, 0), 'fill_level', COALESCE(s.fill_level, 0), 'on_hand', CASE WHEN o.product_id IS NULL THEN COALESCE(s.quantity, 0) END, 'lots', COALESCE(b.lots, '[]')) ORDER BY p.name, p.id), '[]')
               FROM invex.active_products p
               ${photoModel.JOIN}
               LEFT JOIN invex.product_stock s ON s.product_id = p.id AND s.location_id = $1
               LEFT JOIN invex.open_counts o ON $3 AND o.product_id = p.id AND o.location_id = $1
               LEFT JOIN (SELECT x.product_id, json_agg(json_build_object('id', x.id, 'lot', x.batch_no, 'expiry', x.expiry_date, 'quantity', CASE WHEN o.product_id IS NULL THEN x.quantity END)
                                                        ORDER BY x.expiry_date, x.id) AS lots
                            FROM invex.product_batches x LEFT JOIN invex.open_counts o ON $3 AND o.product_id = x.product_id AND o.location_id = $1
                           WHERE x.location_id = $1 AND NOT x.is_deleted AND x.quantity > 0
                           GROUP BY x.product_id) b ON b.product_id = p.id
              WHERE $2::int IS NULL OR p.id = $2) AS products,
            (SELECT COALESCE(json_agg(json_build_object('id', id, 'product_id', product_id, 'quantity', quantity, 'received', received,
                                                        'expected_date', expected_date, 'ordered_at', ordered_at) ORDER BY ordered_at, id), '[]')
               FROM invex.open_restock_orders WHERE location_id = $1 AND ($2::int IS NULL OR product_id = $2)) AS restock_orders,
            (SELECT COALESCE(json_agg(json_build_object(
                      'id', t.id, 'status', t.status, 'from', json_build_object('id', f.id, 'name', f.name), 'to', json_build_object('id', g.id, 'name', g.name),
                      'note', t.note, 'requested_by_id', t.requested_by, 'requested_at', t.requested_at, 'sent_by_id', t.sent_by, 'also_sent', ${ALSO_SENT}, 'sent_at', t.sent_at,
                      'items', (SELECT json_agg(CASE t.status WHEN 'requested' THEN json_build_object('product_id', i.product_id, 'requested', i.requested)
                                                              ELSE json_build_object('product_id', i.product_id) END ORDER BY i.id)
                                  FROM invex.transfer_items i WHERE i.transfer_id = t.id AND (t.status = 'requested' OR i.sent IS NOT NULL))) ORDER BY t.id), '[]')
               FROM invex.transfers t JOIN invex.locations f ON f.id = t.from_location_id JOIN invex.locations g ON g.id = t.to_location_id
              WHERE $2::int IS NULL AND ((t.status = 'in_transit' AND t.to_location_id = $1) OR (t.status = 'requested' AND t.from_location_id = $1))) AS transfers,
            (SELECT COALESCE(json_agg(jsonb_build_object('code', x.code, 'product_id', x.product_id, 'lot', COALESCE(b.batch_no, x.lot),
                                                         'expiry', COALESCE(b.expiry_date, x.expiry), 'status', x.status)
                                      || CASE x.status WHEN 'in_transit' THEN '{}' ELSE jsonb_build_object('pieces', CASE WHEN o.product_id IS NULL OR x.status = 'printed' THEN x.pieces END,
                                                                                                                 'pieces_left', CASE WHEN o.product_id IS NULL OR x.status = 'printed' THEN x.pieces_left END) END ORDER BY x.id), '[]')
               FROM invex.box_labels x LEFT JOIN invex.product_batches b ON b.id = x.batch_id
               LEFT JOIN invex.open_counts o ON $3 AND o.product_id = x.product_id AND o.location_id = $1
              WHERE (x.status = 'printed' OR (x.status = 'in_stock' AND x.location_id = $1)
                     OR (x.status = 'in_transit' AND EXISTS (SELECT 1 FROM invex.transfer_lots y JOIN invex.transfer_items i ON i.id = y.item_id JOIN invex.transfers t ON t.id = i.transfer_id
                                                              WHERE y.label_id = x.id AND t.status = 'in_transit' AND t.to_location_id = $1))) AND ($2::int IS NULL OR x.product_id = $2)) AS labels,
            (SELECT json_build_object('day', (now() AT TIME ZONE 'Asia/Manila')::date,
                      'items', COALESCE((SELECT json_agg(json_build_object('product_id', product_id, 'done', count_id IS NOT NULL) ORDER BY product_id) FROM invex.count_tasks
                                          WHERE location_id = $1 AND day = (now() AT TIME ZONE 'Asia/Manila')::date), '[]'))) AS counts`, [locationId, productId, !productId]);
  return site && { site, ...rest };
};

module.exports = { read };
