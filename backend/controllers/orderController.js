const orderModel = require('../models/orderModel');
const stockModel = require('../src/models/stockModel');
const { scopeLocation, seesSite } = require('../src/utils/locationScope');
const { toId } = require('../src/utils/ids');
const { checkText } = require('../src/utils/input');
const { logActivity } = require('../src/utils/logger');
const { withTransaction, HttpError } = require('../src/utils/transaction');
const notificationService = require('../services/notificationService');

// Stock in and stock out are saved through POST /api/sync (backend/services/records); this reads and undoes them.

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
    return res.json({ success: true, data: orders });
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
    return res.json({ success: true, data: order });
  } catch (error) {
    return next(error);
  }
};

/**
 * PUT /api/orders/:id
 * Only allow updating notes and reference_no.
 */
exports.updateOrder = async (req, res, next) => {
  try {
    const { reference_no, notes } = req.body;
    checkText(req.body, { reference_no: 50 });
    const updated = await orderModel.updateOrder(toId(req.params.id), { reference_no, notes });
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    void logActivity(req.user.id, 'UPDATE_ORDER', 'orders', updated.id, { reference_no });

    return res.json({ success: true, data: updated });
  } catch (error) {
    return next(error);
  }
};

/**
 * DELETE /api/orders/:id
 * Soft delete and REVERSE stock changes.
 */
exports.deleteOrder = async (req, res, next) => {
  try {
    const id = toId(req.params.id);
    await withTransaction(async (client) => {
      // First, so that undoing it twice at the same moment moves the stock once.
      const order = await orderModel.softDeleteOrder(client, id);
      if (!order) throw new HttpError(404, 'Order not found.');
      await stockModel.lockStock(client, order.items.map((item) => item.product_id),
        [order.source_location_id, order.destination_location_id].filter(Boolean));
      for (const item of order.items) {
        await stockModel.applyMovement(client, order.order_type, {
          productId: item.product_id,
          from: order.source_location_id,
          to: order.destination_location_id,
          qty: item.quantity,
          batch: { id: item.batch_id },
        }, { reverse: true });
      }
    });

    void logActivity(req.user.id, 'DELETE_ORDER', 'orders', id);

    // Trigger notification scan for any newly low-stock items after deletion/reversal
    notificationService.requestScan();

    return res.json({ success: true, message: 'Order deleted and stock reversed successfully.' });
  } catch (error) {
    if (error.message.includes('Insufficient stock')) {
      return res.status(400).json({ success: false, message: `Cannot delete order: ${error.message}` });
    }
    return next(error);
  }
};
