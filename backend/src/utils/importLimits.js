// What an import file may hold.
const MAX_ROWS = 2000;
const MAX_COLUMNS = 50;
const MAX_TEXT = 200; // no field takes more

const isEmpty = (v) => !String(v ?? '').trim();
const cut = (v) => (typeof v === 'string' ? v.slice(0, MAX_TEXT) : v);

/** Takes the rows of a file one by one: { rows, count }. Counts those that hold something and keeps at most MAX_ROWS of them. */
function rowKeeper() {
  const kept = { rows: [], count: 0 };
  const add = (row, cells) => {
    if (Object.values(cells).every(isEmpty)) return;
    kept.count += 1;
    if (kept.count <= MAX_ROWS) kept.rows.push({ row, cells: Object.fromEntries(Object.entries(cells).map(([key, v]) => [key, cut(v)])) });
  };
  return { kept, add };
}

const header = (text) => cut(String(text).trim());

function checkColumns(n) {
  if (n > MAX_COLUMNS) throw new Error(`The file has more than ${MAX_COLUMNS} columns.`);
}

module.exports = { MAX_ROWS, isEmpty, rowKeeper, header, checkColumns };
