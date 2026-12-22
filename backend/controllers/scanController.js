const barcodeModel = require('../models/productBarcodeModel');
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

/** POST /api/scan/code { code, location_id }: the product with this barcode, with what this site has of it. */
exports.code = async (req, res) => {
  const site = siteOf(req, res);
  if (!site) return undefined;
  const { code, lot, expiry } = parseCode(req.body.code);
  if (!code) throw new HttpError(400, 'This code could not be read. Scan it again.', { code: 'INVALID_CODE' });
  const barcode = await barcodeModel.find(code);
  if (!barcode) throw new HttpError(404, 'Invex does not know this barcode.', { code: 'UNKNOWN_CODE', barcode: code });
  const { product_id, ...rest } = barcode;
  const snapshot = await snapshotModel.read(site, product_id);
  if (!snapshot) throw new HttpError(400, 'Choose a valid site.', { code: 'INVALID_SITE' });
  return res.json({ success: true, product: snapshot.products[0], barcode: rest, lot: { lot, expiry } });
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
