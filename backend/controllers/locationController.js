const locationModel = require('../models/locationModel');
const countModel = require('../models/countModel');
const { logActivity } = require('../src/utils/logger');
const { scopeLocation } = require('../src/utils/locationScope');
const { siteId } = require('../src/utils/ids');
const { checkText, wholeNumber } = require('../src/utils/input');
const { HttpError, withTransaction } = require('../src/utils/transaction');

const LIMITS = { name: 100, code: 20, address_line: 255, barangay: 100, city: 100, province: 100, postal_code: 10, color: 7 };

/** An opening or closing time that was sent, '07:30'; undefined when none was. */
const readTime = (raw, label) => {
  if (raw === undefined || (typeof raw === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw))) return raw;
  throw new HttpError(400, `The ${label} time must be a time like 09:00.`);
};

/** How many products the site counts a day, when it was sent. */
const readDaily = (raw) => (raw === undefined ? undefined : wholeNumber(raw, 'How many to count a day', 0, 50));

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
    const daily_counts = readDaily(req.body.daily_counts);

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
      daily_counts,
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
    const daily_counts = readDaily(req.body.daily_counts);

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
      daily_counts,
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
    const summary = await locationModel.getLocationSummary(scopeLocation(req, res).locationId, (await countModel.hidden(req.user)).size > 0);
    return res.json({ success: true, data: summary });
  } catch (err) {
    return next(err);
  }
};

exports.getInventoryMatrix = async (req, res, next) => {
  try {
    const closed = await countModel.hidden(req.user);
    const matrix = (await locationModel.getInventoryMatrix(scopeLocation(req, res).locationId)).map((row) => (closed.has(row.id)
      ? { ...row, total: null, by_location: Object.fromEntries(Object.keys(row.by_location).map((site) => [site, null])) } : row));
    return res.json({ success: true, data: matrix });
  } catch (err) {
    return next(err);
  }
};

// What keeps a site from being deleted, as locationModel.countInUse names it: the words for one and for more, and what to do.
const IN_USE = {
  accounts: ['account', 'accounts', 'Move or disable the accounts under Staff (Accounts for a super admin).'],
  devices: ['shared iPad', 'shared iPads', 'Remove the shared iPads on the Shared iPads page.'],
  products: ['product in stock', 'products in stock', 'Transfer the stock, or count it: 0 when nothing is there.'],
  orders: ['open order', 'open orders', 'Ask an admin to cancel the open orders on the Restock page.'],
  transfers: ['transfer that is not finished', 'transfers that are not finished', 'Ask an admin to finish or cancel the transfers on the Transfers page.'],
  reviews: ['record to review', 'records to review', 'Ask an admin to decide the records on the To review page.'],
};

exports.deleteLocation = async (req, res, next) => {
  try {
    const id = siteId(req.params.id);
    await withTransaction(async (client) => {
      const counts = await locationModel.countInUse(client, id);
      if (!counts) throw new HttpError(404, 'Site not found.');
      const left = Object.keys(IN_USE).filter((what) => counts[what]);
      if (left.length) {
        const there = left.map((what) => `${counts[what]} ${IN_USE[what][counts[what] === 1 ? 0 : 1]}`).join(', ');
        throw new HttpError(409, `This site is still in use: ${there}. ${left.map((what) => IN_USE[what][2]).join(' ')}`, { code: 'SITE_IN_USE', ...counts });
      }
      await locationModel.softDeleteLocation(client, id);
    });
    void logActivity(req.user.id, 'DELETE_LOCATION', 'locations', id, null, id);

    return res.json({ success: true, message: 'Site deleted successfully.' });
  } catch (err) {
    return next(err);
  }
};
