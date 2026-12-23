// What an import file may hold.
const MAX_ROWS = 2000;
const MAX_COLUMNS = 50;
const MAX_TEXT = 200; // no field takes more

const isEmpty = (v) => !String(v ?? '').trim();

/** The rows that hold something, at most MAX_ROWS of them with their texts cut, and `count`: how many there are. */
function keepRows(lines) {
  const held = lines.filter(({ cells }) => !Object.values(cells).every(isEmpty));
  const rows = held.slice(0, MAX_ROWS).map(({ row, cells }) => ({
    row, cells: Object.fromEntries(Object.entries(cells).map(([key, v]) => [key, typeof v === 'string' ? v.slice(0, MAX_TEXT) : v])) }));
  return { rows, count: held.length };
}

function checkColumns(n) {
  if (n > MAX_COLUMNS) throw new Error(`The file has more than ${MAX_COLUMNS} columns.`);
}

module.exports = { MAX_ROWS, isEmpty, keepRows, checkColumns };
