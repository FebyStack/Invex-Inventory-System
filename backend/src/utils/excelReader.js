// Reads an Excel file for parseExcel (excelHelper.js), in a thread of its own: { headers, rows: [{ row, cells }], count } of the
// first sheet, and `elsewhere` when only another one has rows.
const { inflateRawSync } = require('node:zlib');
const { parentPort, workerData } = require('node:worker_threads');
const ExcelJS = require('exceljs');

const MAX_UNPACKED = 20 * 1024 * 1024;
const { rowKeeper, header, checkColumns } = require('./importLimits');

/** Unpacks what is in the file up to the limit and keeps none of it: exceljs unpacks everything, however much that is. */
function checkSize(zip) {
  // Only the plain form Excel writes, so that exceljs finds the same entries as this does: one list, right before its end, and as
  // many entries as it says. All ones means that the real number is elsewhere, which only files of over 4 GB need.
  const must = (ok) => { if (!ok) throw new Error('This is not an Excel file.'); };
  const end = zip.lastIndexOf('PK\x05\x06', undefined, 'latin1');
  must(end >= 0 && [4, 6, 8, 10].every((i) => zip.readUInt16LE(end + i) !== 0xffff));
  const from = zip.readUInt32LE(end + 16);
  must(from + zip.readUInt32LE(end + 12) === end);
  let left = MAX_UNPACKED;
  let entries = 0;
  let at = from;
  for (; at < end; entries += 1) {
    must(zip.readUInt32LE(at) === 0x02014b50 && [20, 24, 42].every((i) => zip.readUInt32LE(at + i) !== 0xffffffff));
    const start = zip.readUInt32LE(at + 42);
    const data = zip.subarray(start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28));
    const packed = zip.readUInt16LE(at + 10);
    must(packed === 0 || packed === 8);
    left -= packed ? inflateRawSync(data, { maxOutputLength: Math.max(left, 1) }).length : zip.readUInt32LE(at + 20);
    if (left < 0) throw new RangeError('Too large.');
    at += 46 + zip.readUInt16LE(at + 28) + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  must(at === end && entries > 0 && entries === zip.readUInt16LE(end + 10));
}

/** What the cell shows, where its raw value is something else: 5% is stored as 0.05, a date as a Date, a formula with its result. */
const cellValue = (cell) => {
  const { numFmt, value: raw } = cell;
  const rich = raw?.richText ?? raw?.text?.richText;
  const value = rich ? rich.map((part) => part.text).join('') : raw?.hyperlink ? raw.text : raw?.result ?? raw;
  if (value instanceof Date) return Number.isNaN(+value) ? '#VALUE!' : value.toISOString().slice(0, 10);
  if (value && typeof value === 'object') return value.error ?? '#FORMULA!'; // a formula without a result
  if (typeof value === 'number' && /%/.test(numFmt || '')) return `${Number((value * 100).toFixed(6))}%`;
  return value;
};

(async () => {
  const file = Buffer.from(workerData);
  checkSize(file);
  const workbook = new ExcelJS.Workbook();
  // Rules for typing: exceljs writes them out for every cell they are for, up to a whole sheet.
  await workbook.xlsx.load(file, { ignoreNodes: ['dataValidations'] });

  const worksheet = workbook.worksheets[0]; // Get first worksheet
  if (!worksheet) {
    throw new Error('No worksheet found in the Excel file');
  }

  const headers = [];
  const { kept, add } = rowKeeper();
  worksheet.eachRow((line, row) => {
    const cells = {};
    line.eachCell((cell, column) => {
      checkColumns(column);
      if (row === 1) headers[column - 1] = header(cellValue(cell));
      else cells[headers[column - 1] ?? ''] = cellValue(cell);
    });
    if (row > 1) add(row, cells);
  });
  const elsewhere = !kept.count && workbook.worksheets.some((sheet) => sheet !== worksheet && sheet.actualRowCount > 0);
  parentPort.postMessage({ headers: Array.from(headers, (name) => name ?? ''), elsewhere, ...kept }); // the server's own thread gets no more than it needs
})();
