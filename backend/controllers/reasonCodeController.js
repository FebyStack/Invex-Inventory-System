const reasonCodeModel = require('../models/reasonCodeModel');
const { requireId } = require('../src/utils/input');

/**
 * GET /api/reason-codes
 */
exports.getAll = async (req, res, next) => {
  try {
    const codes = await reasonCodeModel.getAll({ type: req.query.type });
    return res.json({ success: true, count: codes.length, data: codes });
  } catch (error) {
    return next(error);
  }
};

/**
 * GET /api/reason-codes/:id
 */
exports.getById = async (req, res, next) => {
  try {
    const code = await reasonCodeModel.getById(requireId(req.params.id, 'reason'));
    if (!code) {
      return res.status(404).json({ success: false, message: 'Reason code not found.' });
    }
    return res.json({ success: true, data: code });
  } catch (error) {
    return next(error);
  }
};
