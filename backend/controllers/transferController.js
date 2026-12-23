const transferModel = require('../models/transferModel');
const activityLogModel = require('../models/activityLogModel');
const stockModel = require('../src/models/stockModel');
const { logActivity } = require('../src/utils/logger');
const { callProcedure } = require('../src/utils/callProcedure');
const notificationService = require('../services/notificationService');
const { scopeLocation, seesSite } = require('../src/utils/locationScope');
const { siteId } = require('../src/utils/ids');
const { requireId, optionalId, wholeNumber } = require('../src/utils/input');

/**
 * GET /api/transfers
 */
exports.getAllTransfers = async (req, res, next) => {
  try {
    const { product_id, transferred_by, date_from, date_to } = req.query;
    const rows = await transferModel.listTransfers({
      product_id,
      from_location_id: siteId(req.query.from_location_id),
      to_location_id: siteId(req.query.to_location_id),
      // Without `sites.all` only transfers with the person's own site on either side.
      location_id: scopeLocation(req, res).locationId,
      transferred_by,
      date_from,
      date_to,
    });
    return res.json({ success: true, count: rows.length, data: rows });
  } catch (error) {
    return next(error);
  }
};

/**
 * GET /api/transfers/:id
 */
exports.getTransferById = async (req, res, next) => {
  try {
    const transfer = await transferModel.getTransferById(req.params.id);
    if (!transfer || !seesSite(req.user, transfer.from_location_id, transfer.to_location_id)) {
      return res.status(404).json({ success: false, message: 'Transfer not found.' });
    }
    const scope = scopeLocation(req, res);
    if (!scope) return;
    if (scope.locationId && ![transfer.from_location_id, transfer.to_location_id].includes(scope.locationId)) {
      return res.status(404).json({ success: false, message: 'Transfer not found.' });
    }
    return res.json({ success: true, data: transfer });
  } catch (error) {
    return next(error);
  }
};

/**
 * POST /api/transfers
 * Executes a location-to-location stock transfer immediately.
 */
exports.createTransfer = async (req, res, next) => {
  try {
    const { product_id: rawProduct, batch_id: rawBatch, quantity, notes } = req.body;
    const from_location_id = siteId(req.body.from_location_id);
    const to_location_id = siteId(req.body.to_location_id);

    if (!from_location_id || !to_location_id || !rawProduct || quantity === undefined || quantity === null) {
      return res.status(400).json({
        success: false,
        message: 'from_location_id, to_location_id, product_id, and quantity are required.',
      });
    }

    if (from_location_id === to_location_id) {
      return res.status(400).json({
        success: false,
        message: 'from_location_id and to_location_id must not be equal.',
      });
    }

    const product_id = requireId(rawProduct, 'product');
    const batch_id = optionalId(rawBatch, 'batch');
    const transferQuantity = wholeNumber(quantity, 'The quantity', 1);

    // Without `sites.all` people send stock out of their own site (to any site). Pulling from another one takes
    // someone there, or an admin.
    if (!scopeLocation(req, res, from_location_id)) return;

    // sp_transfer_stock checks the source (and the chosen batch), moves the stock and its batches, and writes the
    // transfer log. The activity row follows in the same transaction.
    const transfer = await callProcedure(
      'sp_transfer_stock',
      [product_id, from_location_id, to_location_id, transferQuantity, batch_id, req.user.id, notes || null, null],
      {
        before: async (client) => {
          await stockModel.lockStock(client, [product_id], [from_location_id, to_location_id]);
          if (batch_id) await stockModel.requireBatch(client, batch_id, product_id, from_location_id);
        },
        after: async (client, { p_transfer_id }) => {
          const created = await transferModel.getTransferLog(client, p_transfer_id);
          await activityLogModel.insertLog(client, {
            user_id: req.user.id,
            action: 'TRANSFER',
            entity_type: 'location_transfer_logs',
            entity_id: created.id,
            location_id: from_location_id,
            details: `Transferred ${created.quantity} units of product ${created.product_id} from location ${created.from_location_id} to location ${created.to_location_id}.`,
          });
          return created;
        },
      }
    );

    // Trigger notification scan
    notificationService.requestScan();

    return res.status(201).json({ success: true, data: transfer });
  } catch (error) {
    return next(error);
  }
};

/**
 * DELETE /api/transfers/:id
 * Soft-deletes the transfer log only. Stock is not reversed.
 */
exports.deleteTransfer = async (req, res, next) => {
  try {
    const deleted = await transferModel.softDeleteTransfer(req.params.id);
    if (!deleted) {
      return res.status(404).json({ success: false, message: 'Transfer not found.' });
    }

    void logActivity(req.user.id, 'DELETE_TRANSFER', 'location_transfer_logs', deleted.id, {
      product_id: deleted.product_id,
      quantity: deleted.quantity,
      message: 'Transfer log soft-deleted.',
    }, deleted.from_location_id);

    return res.json({ success: true, message: 'Transfer deleted successfully.' });
  } catch (error) {
    return next(error);
  }
};
