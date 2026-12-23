const multer = require('multer');
const path = require('path');

// Allowed MIME types and the extensions they may carry.
// Used by the file filter to reject extension/MIME mismatches.
const MIME_EXT_MAP = {
  'text/csv': ['.csv'],
  'application/vnd.ms-excel': ['.csv', '.xls'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
};

// File filter for CSV and XLSX — both MIME and extension must agree.
const fileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname).toLowerCase();
  const allowed = MIME_EXT_MAP[file.mimetype];

  if (allowed && allowed.includes(ext)) {
    return cb(null, true);
  }

  // Some browsers report octet-stream for .xlsx — accept by extension as
  // a last resort, but only for the safe spreadsheet extensions.
  if (file.mimetype === 'application/octet-stream' && ['.csv', '.xlsx'].includes(ext)) {
    return cb(null, true);
  }

  return cb(Object.assign(new Error('Only .csv and .xlsx files are allowed.'), { statusCode: 400 }), false);
};

const upload = multer({
  storage: multer.memoryStorage(), // never on the disk, so nothing is left when it breaks off
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB
  },
  fileFilter: fileFilter,
});

module.exports = upload;
