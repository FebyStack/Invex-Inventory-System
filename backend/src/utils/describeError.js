const path = require('node:path');

const root = path.resolve(__dirname, '../../..') + path.sep;

// PostgreSQL's words for these classes name tables, columns and roles. Other classes (22, P0) quote what was sent.
const NO_VALUES = /^(08|23|25|28|3D|40|42|53|54|55|57|58|XX)/;

// What pg says, always in these words, when the database does not answer.
const OF_THE_DRIVER = /^(Query read timeout|Connection terminated( unexpectedly| due to connection timeout)?|timeout exceeded when trying to connect)$/;

/** Where an error came from, one line per call. The message comes first in a stack, and may hold anything: it is cut off. */
function placesOf({ stack, message }) {
  if (typeof stack !== 'string') return [];
  const start = stack.indexOf(message);
  return stack.slice(start < 0 ? 0 : start + message.length).split('\n').filter((line) => /^\s+at /.test(line));
}

/**
 * An error for the log and for invex.server_errors: enough to find it, and nothing anybody typed. Messages of JavaScript errors
 * quote values ("Unexpected token 'h', "hunter2" is not valid JSON"), so for those it is the kind and the place.
 */
function describeError(err) {
  if (err?.severity) { // PostgreSQL
    const about = [err.constraint, err.table, err.column].filter(Boolean).join(', ');
    return `PostgreSQL ${err.code}: ${NO_VALUES.test(err.code) ? err.message : about || 'refused'}`.slice(0, 300);
  }
  if (err?.syscall) return `${err.code} (${err.syscall})`;
  if (OF_THE_DRIVER.test(err?.message)) return err.message;
  const code = err?.extra?.code ?? err?.code;
  const ours = placesOf(err ?? {}).find((line) => line.includes(root) && !line.includes('node_modules'));
  return [
    err?.name ?? 'Error',
    typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) && code,
    ours && `at ${ours.slice(ours.indexOf(root) + root.length).replace(/\)$/, '')}`,
  ].filter(Boolean).join(' ').slice(0, 300);
}

module.exports = { describeError, placesOf };
