const { types } = require('pg');

// The older columns hold a time without its zone (`timestamp`), written in the zone of the database. The driver would read them in
// the zone of this server, which can be another one. Newer columns are `timestamptz` and need none of this.

const byDefault = types.getTypeParser(types.builtins.TIMESTAMP);
let zone;
let clock; // writes a moment as the clocks of the database show it

/** Called with every new connection: `SHOW timezone`. */
function setZone(name) {
  if (name === zone) return;
  zone = name;
  try {
    clock = new Intl.DateTimeFormat('sv-SE', { timeZone: name, dateStyle: 'short', timeStyle: 'medium' });
  } catch {
    clock = null;
    console.error(`❌ The time zone of the database, ${name}, is not one with a name: times may be shown hours off. Set one, like Asia/Manila.`);
  }
}

const asUtc = (text) => Date.parse(`${text.replace(' ', 'T')}Z`);
/** How far the clocks of the database are ahead of UTC at this moment, in milliseconds. */
const ahead = (ms) => { const second = Math.floor(ms / 1000) * 1000; return asUtc(clock.format(second)) - second; };

/** '2026-03-10 09:30:00.123' as the moment it was in the database's zone. */
function readTime(text) {
  if (!clock || !/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(\.\d+)?$/.test(text)) return byDefault(text);
  const shown = asUtc(text);
  return new Date(shown - ahead(shown - ahead(shown)));
}
types.setTypeParser(types.builtins.TIMESTAMP, readTime);

/**
 * When a day in Manila starts (`plus` days later), to compare with one of those columns. `day` is SQL, like '$1'. Compare the column
 * itself with it, so that its index is used.
 */
const manilaDayStart = (day, plus = 0) => `((${day}::date + ${plus})::timestamp AT TIME ZONE 'Asia/Manila')::timestamp`;

module.exports = { setZone, readTime, manilaDayStart };
