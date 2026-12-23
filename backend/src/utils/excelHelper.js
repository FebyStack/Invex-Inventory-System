const { once } = require('node:events');
const { PassThrough } = require('node:stream');
const { buffer } = require('node:stream/consumers');
const { setImmediate } = require('node:timers/promises');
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
 * An Excel file with one sheet: `rows` (any iterable of objects) under `names`. Each row is written and forgotten, and others get
 * their turn in between: a whole workbook in memory is many times the size of its file.
 */
const toExcel = async (rows, names) => {
  const out = new PassThrough();
  const file = buffer(out);
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useStyles: true }); // dates need a style
  const sheet = workbook.addWorksheet('Data');
  sheet.columns = names.map((key) => ({ header: key, key, width: 20 }));
  let n = 0;
  for (const row of rows) {
    sheet.addRow(row).commit();
    n += 1;
    if (n % 200 === 0) {
      await setImmediate();
      const [zip] = sheet.stream.pipes; // exceljs does not wait for it, and what is not packed yet piles up
      if (zip?.writableNeedDrain) await once(zip, 'drain');
    }
  }
  await workbook.commit();
  return file;
};

module.exports = {
  parseExcel,
  toExcel,
};
