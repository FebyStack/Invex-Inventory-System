const Papa = require('papaparse');
const { rowKeeper, header, checkColumns } = require('./importLimits');

/**
 * The text of a file and whether it was saved as Windows once did, where one byte is one letter: then it is only a guess which. A
 * UTF-8 file with a few broken letters stays one: each of those is \ufffd, which no row may have (validateRow).
 */
const decode = (file) => {
  const mark = file.toString('hex', 0, 2);
  if (mark === 'fffe') return [new TextDecoder('utf-16le').decode(file)];
  if (mark === 'feff') return [new TextDecoder('utf-16be').decode(file)];
  try {
    return [new TextDecoder('utf-8', { fatal: true }).decode(file)];
  } catch {
    const text = new TextDecoder().decode(file);
    let good = 0;
    let broken = 0;
    for (const letter of text) {
      if (letter === '\ufffd') broken += 1;
      else if (letter > '\x7f') good += 1;
    }
    if (good >= broken) return [text];
    return [new TextDecoder('windows-1252').decode(file), true];
  }
};

/**
 * Reads a CSV file: { headers, rows: [{ row, cells: { header: text } }], count, older } (rowKeeper, decode). `row` is its number in the
 * file. Every cell stays the text it is: 00123 is no number here. Cells beyond the last column are together in `__parsed_extra`.
 */
const parseCSV = (file) => {
  const [text, older] = decode(file);
  const { data: [first = []], meta: { delimiter } } = Papa.parse(text, { preview: 1 });
  checkColumns(first.length);
  const { kept, add } = rowKeeper();
  let row = 1;
  Papa.parse(text, { header: true, delimiter, transformHeader: header, step: ({ data: { __parsed_extra: extra, ...cells } }) => {
    row += 1;
    add(row, extra ? { ...cells, __parsed_extra: extra.join('') } : cells);
  } });
  return { headers: first.map(header), older, ...kept };
};

// What a formula starts with: = + - @, also as full-width letters, or a tab or line break before it.
const FORMULA = '[=+\\-@\\t\\r\\n\\uff1d\\uff0b\\uff0d\\uff20]';

/**
 * Convert an array of objects to CSV format
 * @param {Array} data - Array of objects
 * @param {Array} [columns] - their names, so that a file without rows still has them
 * Text that a spreadsheet would run as a formula (FORMULA) gets an apostrophe in front.
 * Our own pattern: the library's misses text with a line break in it.
 * @returns {string} CSV formatted string
 */
const toCSV = (data, columns) => Papa.unparse(columns ? { fields: columns, data } : data, { escapeFormulae: new RegExp(`^${FORMULA}`) });
/** The apostrophe that toCSV puts in front. */
const APOSTROPHE = new RegExp(`^'(?=${FORMULA})`);

module.exports = {
  parseCSV,
  toCSV,
  APOSTROPHE,
};
