const labelModel = require('../models/labelModel');
const productModel = require('../models/productModel');
const activityLogModel = require('../models/activityLogModel');
const { labelPdf } = require('../services/labelPdf');
const { MAX_QUANTITY, openStock } = require('../services/records/stock');
const { manilaToday } = require('../services/askTime');
const { toId } = require('../src/utils/ids');
const { requireId, optionalId, wholeNumber, checkText, isDate } = require('../src/utils/input');
const { withTransaction, HttpError } = require('../src/utils/transaction');

const MAX_LABELS = 100;

const log = (client, req, action, product_id, details, location_id) => activityLogModel.insertLog(client, {
  user_id: req.user.id, action, entity_type: 'products', entity_id: product_id, location_id, details: JSON.stringify(details) });

/** The lot of boxes that are at a site already. It must hold `asked` pieces that are in no labelled box yet and do not wait to be written off. */
async function lotInStock(client, product_id, { location_id, batch_id }, asked) {
  const product = (await openStock(client, location_id, [{ product_id }])).get(product_id);
  const lot = (batch_id || !product.track_expiry) && product.lots.find((l) => l.id === batch_id); // the one without an id: pieces in no lot
  if (!lot) throw new HttpError(400, 'Choose the lot these boxes are in.', { code: 'INVALID_LOT' });
  const waiting = await labelModel.waiting(client, product_id, location_id, batch_id);
  const left = Math.max(0, lot.quantity - waiting - await labelModel.labelled(client, product_id, location_id, batch_id));
  if (asked <= left) return lot;
  const said = left ? `Only ${left} pieces${lot.lot ? ` of lot ${lot.lot}` : ''} have no label yet. Make fewer labels, or first void`
    : `${lot.lot ? `Lot ${lot.lot}` : 'This site'} has no pieces without a label. First void`;
  throw new HttpError(409, `${said} the labels of boxes that are gone.${waiting ? ` ${waiting} ${waiting === 1 ? 'piece waits' : 'pieces wait'} to be written off on To review.` : ''}`, { code: 'NOT_ENOUGH', left });
}

/** POST /api/labels { product_id, count, pieces, lot?, expiry?, in_stock?: { location_id, batch_id? } }: with in_stock the boxes are there already. */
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
  const here = req.body.in_stock
    && { location_id: requireId(req.body.in_stock.location_id, 'site'), batch_id: optionalId(req.body.in_stock.batch_id, 'lot') };
  const data = await withTransaction(async (client) => {
    if (!await productModel.lockProduct(client, product_id)) throw new HttpError(404, 'Product not found.');
    const box = here ? await lotInStock(client, product_id, here, count * pieces) : { lot, expiry };
    const labels = await labelModel.create(client, { product_id, count, pieces, lot: box.lot, expiry: box.expiry, here, userId: req.user.id });
    await log(client, req, 'CREATE_LABELS', product_id, { count, pieces, lot: box.lot, expiry: box.expiry, in_stock: Boolean(here) }, here?.location_id);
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
