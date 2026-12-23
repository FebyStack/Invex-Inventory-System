const locationModel = require('../models/locationModel');
const transferModel = require('../models/transferModel');
const { logActivity } = require('../src/utils/logger');
const { scopeLocation } = require('../src/utils/locationScope');
const { siteId } = require('../src/utils/ids');
const { checkText } = require('../src/utils/input');
const { HttpError } = require('../src/utils/transaction');

const LIMITS = { name: 100, code: 20, address_line: 255, barangay: 100, city: 100, province: 100, postal_code: 10, color: 7 };

/** An opening or closing time that was sent, '07:30'; undefined when none was. */
const readTime = (raw, label) => {
  if (raw === undefined || (typeof raw === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw))) return raw;
  throw new HttpError(400, `The ${label} time must be a time like 09:00.`);
};

const normalizeLocationType = (type) => {
  if (type === undefined || type === null) return type;
  const normalized = String(type).toLowerCase();
  return normalized === 'virtual' ? 'storeroom' : normalized;
};

const buildLocationCodeBase = (name) => {
  const words = String(name || '').trim().toUpperCase().match(/[A-Z0-9]+/g) || [];
  if (words.length > 1) {
    return words.map((word) => word[0]).join('').slice(0, 6);
  }
  return (words[0] || 'LOC').slice(0, 6);
};

const generateLocationCode = async (name) => {
  const base = buildLocationCodeBase(name);

  for (let i = 1; i <= 99; i++) {
    const code = `${base}-${String(i).padStart(2, '0')}`;
    const exists = await locationModel.locationCodeExists(code);
    if (!exists) return code;
  }

  return `${base}-${Date.now().toString().slice(-6)}`;
};

exports.getAllLocations = async (req, res, next) => {
  try {
    const locations = await locationModel.getAllLocations();
    return res.json({ success: true, data: locations });
  } catch (err) {
    return next(err);
  }
};

exports.getLocationById = async (req, res, next) => {
  try {
    const location = await locationModel.getLocationById(siteId(req.params.id));

    if (!location) {
      return res.status(404).json({ success: false, message: 'Site not found.' });
    }

    return res.json({ success: true, data: location });
  } catch (err) {
    return next(err);
  }
};

exports.createLocation = async (req, res, next) => {
  try {
    const { name, code, address_line, barangay, city, province, postal_code, type, color } = req.body;
    const normalizedType = normalizeLocationType(type) || 'storeroom';
    checkText(req.body, LIMITS);
    const hours = { open_time: readTime(req.body.open_time, 'opening'), close_time: readTime(req.body.close_time, 'closing') };

    if (!name) {
      return res.status(400).json({ success: false, message: 'name is required.' });
    }

    if (!['warehouse', 'store', 'storeroom'].includes(normalizedType)) {
      return res.status(400).json({
        success: false,
        message: 'type must be warehouse, store, or storeroom.',
      });
    }

    let locationCode = code ? String(code).trim().toUpperCase() : await generateLocationCode(name);
    if (await locationModel.locationCodeExists(locationCode)) {
      locationCode = await generateLocationCode(name);
    }

    const location = await locationModel.createLocation({
      name,
      code: locationCode,
      address_line,
      barangay,
      city,
      province,
      postal_code,
      type: normalizedType,
      color: color || '#6c757d',
      ...hours,
    });

    void logActivity(req.user.id, 'CREATE_LOCATION', 'locations', location.id, {
      name: location.name,
      code: location.code,
    }, location.id);

    return res.status(201).json({ success: true, data: location });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({
        success: false,
        message: 'A site with this code already exists.',
      });
    }
    return next(err);
  }
};

exports.updateLocation = async (req, res, next) => {
  try {
    const { name, code, address_line, barangay, city, province, postal_code, type, color } = req.body;
    const normalizedType = normalizeLocationType(type);
    checkText(req.body, LIMITS);
    const hours = { open_time: readTime(req.body.open_time, 'opening'), close_time: readTime(req.body.close_time, 'closing') };

    if (normalizedType && !['warehouse', 'store', 'storeroom'].includes(normalizedType)) {
      return res.status(400).json({
        success: false,
        message: 'type must be warehouse, store, or storeroom.',
      });
    }

    const updated = await locationModel.updateLocation(siteId(req.params.id), {
      name,
      code,
      address_line,
      barangay,
      city,
      province,
      postal_code,
      type: normalizedType,
      color: color === undefined ? undefined : color || '#6c757d',
      ...hours,
    });

    if (!updated) {
      return res.status(404).json({ success: false, message: 'Site not found.' });
    }

    void logActivity(req.user.id, 'UPDATE_LOCATION', 'locations', updated.id, {
      updatedFields: Object.keys(req.body),
    }, updated.id);

    return res.json({ success: true, data: updated });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({
        success: false,
        message: 'A site with this code already exists.',
      });
    }
    return next(err);
  }
};

exports.getSummary = async (req, res, next) => {
  try {
    const summary = await locationModel.getLocationSummary(scopeLocation(req, res).locationId);
    return res.json({ success: true, data: summary });
  } catch (err) {
    return next(err);
  }
};

exports.getInventoryMatrix = async (req, res, next) => {
  try {
    const matrix = await locationModel.getInventoryMatrix(scopeLocation(req, res).locationId);
    return res.json({ success: true, data: matrix });
  } catch (err) {
    return next(err);
  }
};

exports.deleteLocation = async (req, res, next) => {
  try {
    // Block deletion when products still hold stock at this location.
    // Stock has to be moved out (transfer) or zeroed (adjustment) before
    // the location can be retired.
    const id = siteId(req.params.id);
    const productsHere = await locationModel.countProductsAtLocation(id);
    if (productsHere > 0) {
      return res.status(409).json({
        success: false,
        message: `Cannot delete: ${productsHere} product${productsHere === 1 ? '' : 's'} still hold stock at this site. Transfer or adjust the stock to zero first.`,
      });
    }

    if (await transferModel.countOpen({ locationId: id })) {
      return res.status(409).json({ success: false, message: 'Cannot delete: a transfer from or to this site is not finished. Finish or cancel it first.' });
    }

    const deleted = await locationModel.softDeleteLocation(id);

    if (!deleted) {
      return res.status(404).json({ success: false, message: 'Site not found.' });
    }

    void logActivity(req.user.id, 'DELETE_LOCATION', 'locations', deleted.id, null, deleted.id);

    return res.json({ success: true, message: 'Site deleted successfully.' });
  } catch (err) {
    return next(err);
  }
};
