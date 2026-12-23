const fs = require('fs');
const Papa = require('papaparse');
const { keepRows, checkColumns } = require('./importLimits');

/**
 * Reads a CSV file: { headers, rows: [{ row, cells: { header: text } }], count } (keepRows). `row` is its number in the file. Every cell stays the
 * text it is: 00123 is no number here. Cells beyond the last column are in `__parsed_extra`.
 */
const parseCSV = (filePath) => {
  const { data, meta } = Papa.parse(fs.readFileSync(filePath, 'utf8'), { header: true, transformHeader: (header) => header.trim() });
  const headers = meta.fields ?? [];
  checkColumns(headers.length);
  return { headers, ...keepRows(data.map((cells, i) => ({ row: i + 2, cells }))) };
};

/**
 * Convert an array of objects to CSV format
 * @param {Array} data - Array of objects
 * Text that a spreadsheet would run as a formula (=, +, -, @ first) gets an apostrophe in front.
 * Our own pattern: the library's misses text with a line break in it.
 * @returns {string} CSV formatted string
 */
const toCSV = (data) => Papa.unparse(data, { escapeFormulae: /^[=+\-@\t\r\n]/ });

module.exports = {
  parseCSV,
  toCSV,
};
