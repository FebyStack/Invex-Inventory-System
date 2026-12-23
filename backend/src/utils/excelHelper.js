const { promisify } = require('node:util');
const inflateRaw = promisify(require('node:zlib').inflateRaw);
const ExcelJS = require('exceljs');

const MAX_UNPACKED = 25 * 1024 * 1024; // some 70,000 rows of the import list

/**
 * An .xlsx is a zip, and one of a few hundred KB can unpack to gigabytes. ExcelJS has no limit for that, so the parts are
 * unpacked here first, no further than the limit; the sizes that the file itself names may be wrong.
 */
const checkUnpacked = async (file) => {
  const end = file.lastIndexOf('PK\x05\x06', undefined, 'latin1');
  if (end < 0) throw new Error('Not an Excel file');
  let left = MAX_UNPACKED;
  let at = file.readUInt32LE(end + 16);
  for (let parts = file.readUInt16LE(end + 10); parts > 0; parts -= 1) {
    const [size, start] = [file.readUInt32LE(at + 20), file.readUInt32LE(at + 42)];
    const from = start + 30 + file.readUInt16LE(start + 26) + file.readUInt16LE(start + 28);
    const part = file.subarray(from, from + size);
    const unpacked = file.readUInt16LE(at + 10) === 0 ? part : await inflateRaw(part, { maxOutputLength: left }).catch((err) => {
      if (err.code !== 'ERR_BUFFER_TOO_LARGE') throw err;
      throw Object.assign(new Error('This file holds too much. Split it into smaller files and import them one by one.'), { statusCode: 400 });
    });
    left = Math.max(left - unpacked.length, 1);
    at += 46 + file.readUInt16LE(at + 28) + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
  }
};

/** What the cell shows, where its raw value is something else: 5% is stored as 0.05, a date as a Date. */
const cellValue = (cell) => {
  const { numFmt } = cell;
  const value = cell.value?.result ?? (cell.value?.richText || cell.value?.hyperlink ? cell.text : cell.value);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'number' && /%/.test(numFmt || '')) return `${Number((value * 100).toFixed(6))}%`;
  return value;
};

/**
 * Parse an Excel file into an array of objects
 * @param {Buffer} file - What is in the Excel file
 * @returns {Promise<Array>} Array of parsed objects
 */
const parseExcel = async (file) => {
  await checkUnpacked(file);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(file);

  const worksheet = workbook.worksheets[0]; // Get first worksheet
  if (!worksheet) {
    throw new Error('No worksheet found in the Excel file');
  }

  const results = [];
  let headers = [];

  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) {
      // Assuming first row is headers
      row.eachCell((cell, colNumber) => {
        headers[colNumber] = cell.value;
      });
    } else {
      const rowData = {};
      row.eachCell((cell, colNumber) => {
        // Skip if there's no header for this column
        if (headers[colNumber]) {
          rowData[headers[colNumber]] = cellValue(cell);
        }
      });
      // Ensure empty cells are at least represented if headers exist
      headers.forEach((header, colNumber) => {
          if(header && rowData[header] === undefined) {
              rowData[header] = null;
          }
      });
      results.push(rowData);
    }
  });

  return results;
};

/**
 * Convert an array of objects to an Excel workbook buffer
 * @param {Array} data - Array of objects
 * @returns {Promise<Buffer>} Excel file buffer
 */
const toExcel = async (data) => {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Data');

  if (data && data.length > 0) {
    // Generate columns based on the keys of the first object
    const columns = Object.keys(data[0]).map((key) => ({
      header: key,
      key: key,
      width: 20,
    }));
    worksheet.columns = columns;

    // Add rows
    data.forEach((item) => {
      worksheet.addRow(item);
    });
  }

  return await workbook.xlsx.writeBuffer();
};

module.exports = {
  parseExcel,
  toExcel,
};
