const { Worker } = require('node:worker_threads');
const ExcelJS = require('exceljs');
const { HttpError } = require('./transaction');

const TOO_LARGE = 'This Excel file is too large to read. Copy the rows to import into a new file, without anything else, and upload that.';

/** Reads the first sheet of an Excel file, as parseCSV does. Its thread may end for lack of memory or time; the server goes on. */
const parseExcel = (file) => new Promise((resolve, reject) => {
  const reader = new Worker(require.resolve('./excelReader'), { workerData: file, resourceLimits: { maxOldGenerationSizeMb: 512 } });
  const timer = setTimeout(() => reader.terminate(), 20_000);
  reader.once('message', resolve);
  reader.once('error', (err) => reject(/OUT_OF_MEMORY|BUFFER_TOO_LARGE/.test(err.code) ? new HttpError(400, TOO_LARGE) : err));
  reader.once('exit', () => { clearTimeout(timer); reject(new HttpError(400, TOO_LARGE)); }); // says nothing new after the two above
});

/**
 * Convert an array of objects to an Excel workbook buffer
 * @param {Array} data - Array of objects
 * @param {Array} [names] - of the columns, so that a file without rows still has them
 * @returns {Promise<Buffer>} Excel file buffer
 */
const toExcel = async (data, names = data?.length ? Object.keys(data[0]) : []) => {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Data');

  if (names.length > 0) {
    const columns = names.map((key) => ({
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
