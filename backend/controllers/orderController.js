const orderModel = require('../models/orderModel');
const { readable } = require('../services/recordService');
const { scopeLocation, seesSite } = require('../src/utils/locationScope');
const { toId } = require('../src/utils/ids');

// Stock in and stock out are saved through POST /api/sync (backend/services/records); this only reads them.
// Undoing is POST /api/records/:kind/:id/undo.

/** With its totals; null when a line does not say its number. */
const show = (user, order) => {
  const items = readable(user, order.source_location_id ?? order.destination_location_id, order.items);
  const total = (field) => (items.some((item) => item[field] === null) ? null : items.reduce((sum, item) => sum + item[field], 0));
  return { ...order, items, item_count: new Set(items.map((item) => item.product_id)).size, total_quantity: total('quantity'), total_short: total('short') };
};

/**
 * GET /api/orders
 */
exports.getAllOrders = async (req, res, next) => {
  try {
    const { order_type, date_from, date_to } = req.query;
    const scope = scopeLocation(req, res, req.query.location_id);
    if (!scope) return;
    const orders = await orderModel.getAllOrders({
      order_type,
      location_id: scope.locationId,
      date_from,
      date_to,
    });
    return res.json({ success: true, data: orders.map((order) => show(req.user, order)) });
  } catch (error) {
    return next(error);
  }
};

/**
 * GET /api/orders/:id
 */
exports.getOrderById = async (req, res, next) => {
  try {
    const order = await orderModel.getOrderById(toId(req.params.id));
    if (!order || !seesSite(req.user, order.source_location_id, order.destination_location_id)) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }
    return res.json({ success: true, data: show(req.user, order) });
  } catch (error) {
    return next(error);
  }
};
