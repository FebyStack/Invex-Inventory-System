// Reads an Excel file for parseExcel (excelHelper.js), in a thread of its own: { headers, rows: [{ row, cells }] } of the first sheet.
const fs = require('node:fs');
const { inflateRawSync } = require('node:zlib');
const { parentPort, workerData } = require('node:worker_threads');
const ExcelJS = require('exceljs');

const MAX_UNPACKED = 20 * 1024 * 1024;

/** Unpacks what is in the file up to the limit and keeps none of it: exceljs unpacks everything, however much that is. */
function checkSize(zip) {
  const end = zip.lastIndexOf('PK\x05\x06', undefined, 'latin1');
  // All ones: the real numbers are elsewhere, which only files of over 4 GB need.
  if (end < 0 || [4, 6, 8, 10].some((i) => zip.readUInt16LE(end + i) === 0xffff) || zip.readUInt32LE(end + 12) === 0xffffffff) throw new Error('This is not an Excel file.');
  let left = MAX_UNPACKED;
  for (let at = zip.readUInt32LE(end + 16); at < end;) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('This is not an Excel file.');
    const start = zip.readUInt32LE(at + 42);
    const data = zip.subarray(start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28));
    if (zip.readUInt16LE(at + 10) === 8) left -= inflateRawSync(data, { maxOutputLength: Math.max(left, 1) }).length;
    at += 46 + zip.readUInt16LE(at + 28) + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
}

/** What the cell shows, where its raw value is something else: 5% is stored as 0.05, a date as a Date, a formula with its result. */
const cellValue = (cell) => {
  const { numFmt, value: raw } = cell;
  const rich = raw?.richText ?? raw?.text?.richText;
  const value = rich ? rich.map((part) => part.text).join('') : raw?.hyperlink ? raw.text : raw?.result ?? raw;
  if (value instanceof Date) return Number.isNaN(+value) ? '#VALUE!' : value.toISOString().slice(0, 10);
  if (value && typeof value === 'object') return value.error ?? '#FORMULA!'; // a formula without a result
  if (typeof value === 'number' && /%/.test(numFmt || '')) return `${Number((value * 100).toFixed(6))}%`;
  return typeof value === 'string' ? value.slice(0, 1000) : value; // no field takes more
};

(async () => {
  const file = fs.readFileSync(workerData);
  checkSize(file);
  const workbook = new ExcelJS.Workbook();
  // Rules for typing: exceljs writes them out for every cell they are for, up to a whole sheet.
  await workbook.xlsx.load(file, { ignoreNodes: ['dataValidations'] });

  const worksheet = workbook.worksheets[0]; // Get first worksheet
  if (!worksheet) {
    throw new Error('No worksheet found in the Excel file');
  }

  const headers = [];
  const rows = [];
  worksheet.eachRow((line, row) => {
    const cells = {};
    line.eachCell((cell, column) => {
      if (row === 1) headers[column - 1] = String(cellValue(cell)).trim();
      else cells[headers[column - 1] ?? ''] = cellValue(cell);
    });
    if (row > 1) rows.push({ row, cells });
  });
  parentPort.postMessage({ headers: Array.from(headers, (header) => header ?? ''), rows });
})();
