const fs = require('fs');
const Papa = require('papaparse');

/**
 * Parse a CSV file into an array of objects
 * @param {string} filePath - Path to the CSV file
 * @returns {Promise<Array>} Array of parsed objects
 */
const parseCSV = (filePath) => {
  return new Promise((resolve, reject) => {
    const fileContent = fs.readFileSync(filePath, 'utf8');
    Papa.parse(fileContent, {
      header: true,
      skipEmptyLines: true,
      dynamicTyping: true, // Automatically converts numbers/booleans
      complete: (results) => {
        resolve(results.data);
      },
      error: (error) => {
        reject(error);
      },
    });
  });
};

/**
 * Convert an array of objects to CSV format
 * @param {Array} data - Array of objects
 * @param {Array} [columns] - their names, so that a file without rows still has them
 * Text that a spreadsheet would run as a formula (=, +, -, @ first) gets an apostrophe in front.
 * Our own pattern: the library's misses text with a line break in it.
 * @returns {string} CSV formatted string
 */
const toCSV = (data, columns) => Papa.unparse(columns ? { fields: columns, data } : data, { escapeFormulae: /^[=+\-@\t\r\n]/ });

module.exports = {
  parseCSV,
  toCSV,
};
