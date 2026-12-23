// Ask Invex time words: exact windows from the question, on the Asia/Manila calendar. Pure, no I/O.
// readTime(question, { today, ahead }) -> { days } | { from, to, name } | null. Dates are 'YYYY-MM-DD', inclusive.
// ahead (expiry questions): this week and this month run from today to their end instead of from their start.

// Made once: a formatter costs far more than its use, and an export asks thousands of times.
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' });
const TIME = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit' });
const manilaToday = (now = new Date()) => DAY.format(now);

/** '09:00' in Manila. */
const manilaTime = (at) => TIME.format(at);

const parse = (ymd) => new Date(`${ymd}T00:00:00Z`);
const fmt = (d) => d.toISOString().slice(0, 10);
const addDays = (ymd, n) => { const d = parse(ymd); d.setUTCDate(d.getUTCDate() + n); return fmt(d); };
const monday = (ymd) => addDays(ymd, -((parse(ymd).getUTCDay() + 6) % 7));
const monthStart = (ymd) => `${ymd.slice(0, 8)}01`;
const monthEnd = (ymd) => { const d = parse(monthStart(ymd)); d.setUTCMonth(d.getUTCMonth() + 1, 0); return fmt(d); };
const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 86400000);

const norm = (text) => String(text).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const NAMED = [
  ['this_week', ['ani nga semana', 'karong semanaha', 'this week', 'ngayong linggo', 'itong linggo'],
    (t, ahead) => [ahead ? t : monday(t), ahead ? addDays(monday(t), 6) : t]],
  ['last_week', ['miaging semana', 'last week', 'nakaraang linggo', 'noong isang linggo'], (t) => [addDays(monday(t), -7), addDays(monday(t), -1)]],
  ['this_month', ['karong bulana', 'ani nga bulan', 'this month', 'ngayong buwan', 'itong buwan'], (t, ahead) => [ahead ? t : monthStart(t), ahead ? monthEnd(t) : t]],
  ['last_month', ['miaging bulan', 'last month', 'nakaraang buwan', 'noong isang buwan'], (t) => { const end = addDays(monthStart(t), -1); return [monthStart(end), end]; }],
  ['today', ['karon', 'karong adlawa', 'today', 'ngayon'], (t) => [t, t]],
  ['yesterday', ['gahapon', 'kahapon', 'yesterday'], (t) => [addDays(t, -1), addDays(t, -1)]],
];
// "sa 7 ka adlaw", "last 14 days", "in the next 2 weeks", "sulod sa 2 ka semana", "sa nakaraang 2 linggo", "sa loob ng 3 araw".
const DAYS = /(?:^| )(?:sa|last|past|next|in|within|loob ng) (?:the )?(?:last |next |past |nakaraang |huling )?(\d+) (?:na )?(ka adlaw|days?|araw|ka semana|weeks?|linggo)(?: |$)/;
const WEEK_UNITS = new Set(['ka semana', 'week', 'weeks', 'linggo']);

function readTime(question, { today = manilaToday(), ahead = false } = {}) {
  const q = ` ${norm(question)} `;
  const found = [];
  for (const [name, phrases, make] of NAMED) {
    if (phrases.some((p) => q.includes(` ${p} `))) {
      const [from, to] = make(today, ahead);
      found.push({ from, to, name });
    }
  }
  const n = q.match(DAYS);
  if (n) found.push({ days: Math.min(365, Math.max(1, Number(n[1]) * (WEEK_UNITS.has(n[2]) ? 7 : 1))) });
  return found.length === 1 ? found[0] : null;
}

module.exports = { readTime, manilaToday, manilaTime, addDays, daysBetween };
