const config = require('../src/config/env');
const { slots } = require('../src/utils/slots');

// How often one person, or one shared device, may ask for what costs the server most. Far above the busiest clinic: a
// scanner at two boxes a second, a day of waiting records, one export after another. Kept in memory: there is one server.
const HEAVY = true; // reads or builds a lot: only a few of these run at the same time, the others wait
const FILE = 'file'; // heavy, and one at a time: the largest take some 150 MB while they are made
const RULES = [ // the first that fits: route, requests a minute, heavy
  ['POST /sync', 600],
  ['POST /sync/(handover|settle)', 120],
  ['GET /sync/snapshot', 300],
  ['POST /scan/code', 600],
  ['POST /(scan/photo|products/read-photos)', 120], // read by AI, which has its own limit for a day
  ['(POST|PUT) /products.*', 240], // photos
  ['GET /export/.+', 120, FILE],
  ['GET /(labels\\.pdf|restock\\.pdf)', 120, HEAVY],
  ['POST /import/.+', 30, HEAVY],
  ['GET /(reports/(movement-log|stock-summary|site-comparison)|forecast)', 120, HEAVY],
  ['POST /forecast/summary', 30],
  ['GET /(reports|activity-logs|audit-logs).*', 240],
  ['POST /push/test', 10],
  ['GET /system/health', 120], // a dozen queries; the page asks every few seconds while a backup runs
  ['POST /system/backup', 10],
].map(([route, perMinute, heavy]) => ({ route: new RegExp(`^${route.replace(' ', ' /api')}/?$`, 'i'), perMinute, heavy, asked: new Map() }));

// Heavy ones at the same time: one database connection stays free for the daily work, and one person never takes every place.
const AT_ONCE = Math.max(1, Math.min(4, config.db.poolMax - 1));
const heavy = slots({ each: Math.ceil(AT_ONCE / 2), all: AT_ONCE, ms: 30_000 });
const file = slots({ each: 1, all: 1, ms: 30_000 });

/** Seconds to wait before `who` may ask again, or 0. What is left (at most a minute's worth) grows back all the time. */
function secondsToWait({ perMinute, asked }, who, now = Date.now()) {
  if (asked.size > 500) for (const [key, { at }] of asked) if (now - at > 60_000) asked.delete(key); // full again
  const { left, at } = asked.get(who) ?? { left: perMinute, at: now };
  const has = Math.min(perMinute, left + ((now - at) / 60_000) * perMinute);
  if (has < 1) return Math.ceil(((1 - has) * 60) / perMinute);
  asked.set(who, { left: has - 1, at: now });
  return 0;
}

const refuse = (res, seconds, message) => res.status(429).set('Retry-After', String(seconds))
  .json({ success: false, code: 'TOO_MANY_REQUESTS', message: `${message} Try again in ${seconds} second${seconds === 1 ? '' : 's'}.`, retry_after_seconds: seconds });

/** For the API's description: whether a route has a limit. */
const isLimited = (method, path) => RULES.some((r) => r.route.test(`${method.toUpperCase()} /api${path}`));

/** Part of authenticate, so no route is forgotten: `req.user` is known. Nothing of a refused request was read or saved. */
async function limits(req, res, next) {
  const route = `${req.method === 'HEAD' ? 'GET' : req.method} ${req.baseUrl}${req.path}`;
  const rule = RULES.find((r) => r.route.test(route));
  if (!rule || req.limited) return next(); // a route with its own body limit signs in twice (app.js)
  req.limited = true;
  const who = req.user.device ? `device ${req.user.device.id}` : req.user.id;
  const seconds = secondsToWait(rule, who);
  if (seconds) return refuse(res, seconds, 'That was a lot in a short time.');
  if (!rule.heavy) return next();

  const places = [];
  const giveBack = () => places.forEach((back) => back());
  try {
    if (rule.heavy === FILE) places.push(await file(who));
    places.push(await heavy(who));
  } catch {
    giveBack();
    return refuse(res, 10, 'Invex is busy with other reports and files.');
  }
  if (res.destroyed) return giveBack(); // nobody waits for it any more
  // The place is free when the work is done, not when the person has gone; a file that was cut off never says it is done.
  const { end } = res;
  res.end = (...args) => { giveBack(); return end.apply(res, args); };
  res.once('close', () => { if (!res.writableEnded) setTimeout(giveBack, 30_000).unref(); });
  return next();
}

module.exports = { limits, isLimited };
