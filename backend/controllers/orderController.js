const orderModel = require('../models/orderModel');
const productModel = require('../models/productModel');
const transferModel = require('../models/transferModel');
const stockModel = require('../src/models/stockModel');
const { scopeLocation, seesSite } = require('../src/utils/locationScope');
const { siteId } = require('../src/utils/ids');
const { requireId, optionalId, wholeNumber, price, checkText } = require('../src/utils/input');
const { logActivity } = require('../src/utils/logger');
const { withTransaction } = require('../src/utils/transaction');
const { callProcedure } = require('../src/utils/callProcedure');
const notificationService = require('../services/notificationService');

const ORDER_REF_PREFIX = {
  IN: 'IN',
  OUT: 'OUT',
  TRANSFER: 'TRF',
};

/** e.g. OUT-P-00012+2-00031: the first line's product code, how many more lines, the order id. */
const setGeneratedReference = async (client, orderType, orderId, items) => {
  const code = String(await productModel.getProductCode(items[0].product_id, client)).replace(/[^A-Z0-9-]/gi, '').toUpperCase();
  const more = items.length > 1 ? `+${items.length - 1}` : '';
  const reference = `${ORDER_REF_PREFIX[orderType]}-${code}${more}-${String(orderId).padStart(5, '0')}`.slice(0, 50);
  await orderModel.updateOrderReference(client, orderId, reference);
};

const lockOrderStock = (client, items, locationIds) => stockModel.lockStock(client, items.map((i) => i.product_id), locationIds);

/**
 * An IN or OUT order is one stored procedure (sp_process_stock_in / sp_process_stock_out): the order, its lines,
 * the stock and the batches. A missing reference number is generated after. Returns the saved order row.
 */
const createStockOrder = (user, locationId, { order_type, supplier_id, reference_no, notes, items }) => {
  const incoming = order_type === 'IN';
  const lines = JSON.stringify(items.map((item) => ({
    product_id: item.product_id,
    quantity: item.quantity,
    unit_price: item.unit_price,
    // A batch is only made for a stock-in line that names both.
    ...(incoming && item.batch_no && item.expiry_date ? { batch_no: item.batch_no, expiry_date: item.expiry_date } : {}),
  })));
  const params = incoming
    ? [locationId, supplier_id || null, reference_no || null, notes || null, lines, user.id, null]
    : [locationId, reference_no || null, notes || null, lines, user.id, null];

  return callProcedure(incoming ? 'sp_process_stock_in' : 'sp_process_stock_out', params, {
    before: (client) => lockOrderStock(client, items, [locationId]),
    after: async (client, { p_order_id }) => {
      if (!reference_no) await setGeneratedReference(client, order_type, p_order_id, items);
      return orderModel.getCreatedOrder(client, p_order_id);
    },
  });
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
    const order = await orderModel.getOrderById(req.params.id);
    if (!order || !seesSite(req.user, order.source_location_id, order.destination_location_id)) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }
    return res.json({ success: true, data: order });
  } catch (error) {
    return next(error);
  }
};

/**
 * POST /api/orders
 * Complex transactional creation of an order and its items.
 */
exports.createOrder = async (req, res, next) => {
  try {
    const {
      order_type,
      reference_no,
      notes,
    } = req.body;
    let { items } = req.body; // Array of { product_id, quantity, unit_price, batch_no, expiry_date }
    const source_location_id = siteId(req.body.source_location_id);
    const destination_location_id = siteId(req.body.destination_location_id);

    if (!order_type || !items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: 'order_type and items[] are required.' });
    }

    if (!stockModel.ORDER_TYPES.includes(order_type)) {
      return res.status(400).json({ success: false, message: 'order_type must be IN, OUT, or TRANSFER.' });
    }

    if (order_type === 'IN' && !destination_location_id) {
      return res.status(400).json({ success: false, message: 'destination_location_id is required for stock-in orders.' });
    }

    if (order_type === 'OUT' && !source_location_id) {
      return res.status(400).json({ success: false, message: 'source_location_id is required for stock-out orders.' });
    }

    if (order_type === 'TRANSFER' && (!source_location_id || !destination_location_id)) {
      return res.status(400).json({ success: false, message: 'source_location_id and destination_location_id are required for transfers.' });
    }

    checkText(req.body, { reference_no: 50 });
    const supplier_id = optionalId(req.body.supplier_id, 'supplier');
    items = items.map((item) => {
      checkText({ ...item }, { batch_no: 50 });
      return {
        ...item,
        product_id: requireId(item?.product_id, 'product'),
        quantity: wholeNumber(item?.quantity, 'The quantity', 1),
        unit_price: price(item?.unit_price),
      };
    });

    // Without `sites.all`: stock in lands at the person's own site, stock out and transfers leave from it (a transfer
    // may go to any site). Only the side the stock moves at is checked: an OUT order naming their site as destination
    // would otherwise empty another site's source.
    const scope = scopeLocation(req, res, order_type === 'IN' ? destination_location_id : source_location_id);
    if (!scope) return;

    // IN and OUT run as one stored procedure. A TRANSFER order has no procedure: each line moves with
    // stockModel.applyMovement (the same database batch rules) and is logged as a transfer.
    const order = order_type !== 'TRANSFER' ? await createStockOrder(req.user, scope.locationId, { ...req.body, supplier_id, items }) : await withTransaction(async (client) => {
      await lockOrderStock(client, items, [source_location_id, destination_location_id]);
      const created = await orderModel.createOrder(client, {
        order_type,
        source_location_id,
        destination_location_id,
        supplier_id,
        user_id: req.user.id,
        reference_no,
        notes,
      });

      for (const item of items) {
        await orderModel.createOrderItem(client, {
          order_id: created.id,
          product_id: item.product_id,
          batch_id: null,
          quantity: item.quantity,
          unit_price: item.unit_price,
        });

        await stockModel.applyMovement(client, 'TRANSFER', {
          productId: item.product_id,
          from: source_location_id,
          to: destination_location_id,
          qty: item.quantity,
        });

        // Record in location_transfer_logs for centralized transfer history
        await transferModel.insertTransferLog(client, {
          from_location_id: source_location_id,
          to_location_id: destination_location_id,
          product_id: item.product_id,
          batch_id: null,
          quantity: item.quantity,
          transferred_by: req.user.id,
          notes: `Order ${created.reference_no || created.id} transfer`,
        });
      }

      if (!reference_no) await setGeneratedReference(client, order_type, created.id, items);
      return orderModel.getCreatedOrder(client, created.id);
    });

    void logActivity(req.user.id, `CREATE_${order_type}_ORDER`, 'orders', order.id, {
      reference_no: order.reference_no,
      itemCount: items.length,
    });

    // Trigger notification scan for any new low-stock items
    notificationService.requestScan();

    return res.status(201).json({ success: true, data: order });
  } catch (error) {
    // Map specific stock error to 400 Bad Request
    if (error.message.includes('Insufficient stock')) {
      return res.status(400).json({ success: false, message: error.message });
    }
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
    const updated = await orderModel.updateOrder(req.params.id, { reference_no, notes });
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
    const { id } = req.params;

    // Get order and items before deleting
    const order = await orderModel.getOrderById(id);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    await withTransaction(async (client) => {
      await lockOrderStock(client, order.items, [order.source_location_id, order.destination_location_id].filter(Boolean));
      // 1. Undo each item's stock movement
      for (const item of order.items) {
        await stockModel.applyMovement(client, order.order_type, {
          productId: item.product_id,
          from: order.source_location_id,
          to: order.destination_location_id,
          qty: item.quantity,
          batch: { id: item.batch_id },
        }, { reverse: true });
      }

      // 2. Soft-delete
      await orderModel.softDeleteOrder(id, client);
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
