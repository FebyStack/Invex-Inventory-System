const barcodeModel = require('../models/productBarcodeModel');
const countModel = require('../models/countModel');
const labelModel = require('../models/labelModel');
const productModel = require('../models/productModel');
const snapshotModel = require('../models/snapshotModel');
const { readBox } = require('../services/photoReadService');
const { match } = require('../services/matchService');
const { parseCode } = require('../src/utils/barcode');
const { readPhoto } = require('../src/utils/jpeg');
const { scopeLocation } = require('../src/utils/locationScope');
const { HttpError } = require('../src/utils/transaction');

/** The site someone is scanning at, or null after answering 403. */
function siteOf(req, res) {
  const scope = scopeLocation(req, res, req.body.location_id);
  if (scope && !scope.locationId) throw new HttpError(400, 'Choose a site.', { code: 'INVALID_SITE' });
  return scope?.locationId ?? null;
}

/**
 * A box label (labelModel) as the scan screens show it, or undefined when the code is not one Invex knows. One that is on its way
 * can only be scanned where it goes, to receive it.
 */
async function boxOf(sent, site, { receiving, blind }) {
  const code = labelModel.readCode(sent);
  const found = code && await labelModel.find(code);
  if (!found) return undefined;
  const { id, product_id, pieces, pieces_left, status, lot, expiry, location_id, location_name, going_to, going_to_id } = found;
  if (status === 'in_transit' && !(receiving && going_to_id === site)) {
    throw new HttpError(409, `This box is on its way to ${going_to}.`, { code: 'LABEL_IN_TRANSIT', location_name: going_to });
  }
  if (location_id && location_id !== site && status !== 'in_transit') throw new HttpError(409, `This box is at ${location_name}.`, { code: 'LABEL_OTHER_SITE', location_name });
  return { product_id, label: { id, code, ...(!blind && { pieces, pieces_left }), status, lot, expiry } };
}

/**
 * POST /api/scan/code { code, location_id, for? }: the product with this barcode or box label, with what this site has of it. A barcode
 * can be on several: `products` has them all, for a person to choose; `product` and `barcode` are the first one. For 'receive' and for 'count'
 * there are no numbers: whoever counts does not know them. They are null of what somebody has to count first (countModel.hidden).
 */
exports.code = async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return undefined;
  const receiving = req.body.for === 'receive';
  const blind = receiving || req.body.for === 'count';
  const closed = await countModel.hidden(req.user);
  const box = await boxOf(req.body.code, site, { receiving, blind });
  if (!blind && closed.has(box?.product_id)) Object.assign(box.label, { pieces: null, pieces_left: null });
  const { code, lot, expiry } = box ? box.label : parseCode(req.body.code);
  if (!code) throw new HttpError(400, 'This code could not be read. Scan it again.', { code: 'INVALID_CODE' });
  const owners = box ? [{ product_id: box.product_id }] : await barcodeModel.find(code);
  if (!owners.length) throw new HttpError(404, 'Invex does not know this barcode.', { code: 'UNKNOWN_CODE', barcode: code });
  const products = [];
  for (const { product_id } of owners) {
    const snapshot = await snapshotModel.read(site, product_id);
    if (!snapshot) throw new HttpError(400, 'Choose a valid site.', { code: 'INVALID_SITE' });
    const [{ on_hand, lots, ...product }] = snapshot.products;
    const known = (quantity) => (blind ? {} : { quantity: closed.has(product_id) ? null : quantity });
    products.push({ ...product, ...(!blind && { on_hand: known(on_hand).quantity }), lots: lots.map(({ quantity, ...lot_ }) => ({ ...lot_, ...known(quantity) })) });
  }
  const [{ product_id, ...barcode }] = owners;
  return res.json({ success: true, product: products[0], products, barcode: box ? null : barcode, lot: { lot, expiry }, label: box?.label ?? null });
};

/**
 * POST /api/scan/photo { photo, location_id }: which product this is (matchService). The photo and what was read from it
 * are only passed on; the lot and the expiry date go back because the form asks for them.
 */
exports.photo = async (req, res) => {
  if (!siteOf(req, res)) return undefined;
  const read = await readBox({ front: readPhoto(req.body.photo, 'scanned') }, { userId: req.user.id, purpose: 'scan' });
  const found = match(read, await productModel.listForMatching());
  return res.json({ success: true, ...found, ...(found.result !== 'none' && { read: { lot: read.lot, expiry: read.expiry } }) });
};
