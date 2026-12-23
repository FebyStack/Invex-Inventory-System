const ExcelJS = require('exceljs');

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
 * @param {string} filePath - Path to the Excel file
 * @returns {Promise<Array>} Array of parsed objects
 */
const parseExcel = async (filePath) => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);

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
