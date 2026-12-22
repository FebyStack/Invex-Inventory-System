const labelModel = require('../models/labelModel');
const productModel = require('../models/productModel');
const activityLogModel = require('../models/activityLogModel');
const { labelPdf } = require('../services/labelPdf');
const { MAX_QUANTITY } = require('../services/records/stock');
const { manilaToday } = require('../services/askTime');
const { toId } = require('../src/utils/ids');
const { requireId, wholeNumber, checkText, isDate } = require('../src/utils/input');
const { withTransaction, HttpError } = require('../src/utils/transaction');

const MAX_LABELS = 100;

const log = (client, req, action, product_id, details) => activityLogModel.insertLog(client, {
  user_id: req.user.id, action, entity_type: 'products', entity_id: product_id, details: JSON.stringify(details) });

/** POST /api/labels { product_id, count, pieces, lot?, expiry? } */
exports.create = async (req, res) => {
  const product_id = requireId(req.body.product_id, 'product');
  const count = wholeNumber(req.body.count, 'How many labels', 1);
  const pieces = wholeNumber(req.body.pieces, 'The pieces in each box', 1);
  if (count > MAX_LABELS) throw new HttpError(400, `Make at most ${MAX_LABELS} labels at a time.`);
  if (pieces > MAX_QUANTITY) throw new HttpError(400, 'A box can have at most 100,000 pieces.');
  checkText(req.body, { lot: 50 });
  const lot = req.body.lot?.trim() || null;
  const expiry = req.body.expiry || null;
  if (expiry && (!isDate(expiry) || expiry < manilaToday())) throw new HttpError(400, 'Enter a real expiry date that is not in the past.');
  const data = await withTransaction(async (client) => {
    if (!await productModel.lockProduct(client, product_id)) throw new HttpError(404, 'Product not found.');
    const labels = await labelModel.create(client, { product_id, count, pieces, lot, expiry, userId: req.user.id });
    await log(client, req, 'CREATE_LABELS', product_id, { count, pieces, lot, expiry });
    return labels;
  });
  return res.status(201).json({ success: true, data });
};

/** GET /api/labels?product_id= */
exports.list = async (req, res) => res.json({ success: true, data: await labelModel.list(requireId(req.query.product_id, 'product')) });

/** GET /api/labels.pdf?ids=1,2,3 */
exports.pdf = async (req, res) => {
  const ids = [...new Set(String(req.query.ids ?? '').split(',').map(toId))];
  if (ids.includes(null) || ids.length > MAX_LABELS) throw new HttpError(400, `Choose 1 to ${MAX_LABELS} labels.`);
  const labels = await labelModel.forPrint(ids);
  if (labels.length < ids.length) throw new HttpError(404, 'One of these labels was not found or is cancelled. Load the list again.');
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="labels.pdf"' });
  return res.send(await labelPdf(labels));
};

/** POST /api/labels/:id/void: nobody can use the sticker any more. The stock stays as it is. */
exports.cancel = async (req, res) => {
  const id = toId(req.params.id);
  const data = await withTransaction(async (client) => {
    const label = id ? await labelModel.cancel(client, id) : undefined;
    if (label === undefined) throw new HttpError(404, 'Label not found.');
    if (!label) throw new HttpError(409, 'This label was cancelled already.', { code: 'LABEL_VOID' });
    await log(client, req, 'VOID_LABEL', label.product_id, { label: label.code });
    return label;
  });
  return res.json({ success: true, data });
};
