const config = require('../src/config/env');
const { version } = require('../../package.json');
const systemModel = require('../models/systemModel');
const backupModel = require('../models/backupModel');
const photoReadModel = require('../models/photoReadModel');
const supabaseAuth = require('./supabaseAuthService');
const pushService = require('./pushService');
const backupService = require('./backupService');
const { isConfigured } = require('./groqClient');
const { isOpen } = require('./restockService');
const { manilaTime } = require('./askTime');
const { deviceLabel } = require('../src/utils/deviceLabel');
const { describeError } = require('../src/utils/describeError');

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A card: "Check this" when something on it needs somebody. */
const card = (look, data) => ({ status: look ? 'check' : 'ok', ...data });

let said = '';
/** The migration files the database misses, in the order to run them. The log names them, once and again when they change. */
async function missingMigrations() {
  const files = await systemModel.missingMigrations();
  const names = files.join(', ');
  if (names && names !== said) console.error(`❌ The database is behind this version of Invex. Run these files of database/migrations, in this order: ${names}`);
  said = names;
  return files;
}

const CARDS = {
  async hourly(now) {
    const full = Math.floor(now / HOUR) * HOUR;
    const latest = now - full < 5 * 60_000 ? 1 : 0; // the message of this hour may still be on its way
    const hours = Array.from({ length: 24 - latest }, (_, i) => new Date(full - (23 - i) * HOUR));
    const sites = (await systemModel.hourly()).map(({ since, done, ...site }) => {
      const sent = new Set(done.map(Number));
      return { ...site, missed: hours.filter((hour) => hour >= since && isOpen(manilaTime(hour), site) && !sent.has(Number(hour))) };
    });
    return card(sites.some((site) => site.missed.length), { sender_on: config.restockSender, sites });
  },

  async push() {
    const reasons = await systemModel.pushFailures();
    return card(reasons.length, { on: Boolean(pushService.key()), failed: reasons.reduce((sum, r) => sum + r.count, 0), reasons });
  },

  async photo_reads() {
    const outcomes = await photoReadModel.today();
    const limit = config.groq.photoReadsPerDay;
    const count = (...names) => outcomes.reduce((sum, o) => sum + (names.includes(o.outcome) ? o.count : 0), 0);
    const used = outcomes.reduce((sum, o) => sum + (o.outcome === 'limit' ? 0 : o.count), 0);
    return card((limit > 0 && used >= limit) || count('timeout', 'unavailable') > count('ok'), { used, limit, outcomes });
  },

  async sign_ins() {
    const events = await systemModel.signInEvents();
    const locked = await systemModel.lockedPins();
    const failed = events.reduce((sum, e) => sum + e.sign_in_failed + e.pin_failed + e.pin_locked + e.account_disabled_try, 0);
    const nobody = events.find((e) => e.username === null);
    return card(locked.length || failed >= 10, {
      failed, people: events.filter((e) => e.username !== null), locked,
      unknown: { count: nobody?.sign_in_failed ?? 0, last_at: nobody?.last_at ?? null },
    });
  },

  async errors() {
    const rows = await systemModel.errors();
    return card(rows.length, { count: rows[0]?.total ?? 0, latest: rows.map(({ total, ...error }) => error) });
  },

  database: async () => card(false, { bytes: await systemModel.databaseSize(), tables: await systemModel.biggestTables() }),

  async waiting(now) {
    const kinds = await systemModel.waiting();
    return card(kinds.some((k) => now - k.oldest_at > DAY), { total: kinds.reduce((sum, k) => sum + k.count, 0), kinds });
  },

  async app(now) {
    const missing = await missingMigrations();
    return card(missing.length, {
      version, node: process.version, uptime_seconds: Math.floor(process.uptime()), started_at: new Date(now - process.uptime() * 1000),
      migration: await systemModel.migration(), missing, ai: isConfigured(), push: Boolean(pushService.key()), supabase_sign_in: supabaseAuth.isSupabaseAuthConfigured(),
    });
  },

  async backup(now) {
    const { hour, keepDays, key, dir } = config.backup;
    await backupService.closeStopped(); // of a server that is gone: nothing is being made
    const runs = await backupModel.overview();
    // A night takes a day and a bit: two hours for a server that starts late or a backup that takes long.
    const old = !runs.last_good || now - runs.last_good.finished_at > DAY + 2 * HOUR;
    return card(old || runs.last.ok === false || runs.last_good.message, { hour, keep_days: keepDays, key: Boolean(key), folder: Boolean(dir), ...runs });
  },

  async devices() {
    const devices = (await systemModel.notSynced()).map(({ shared_name, user_agent, ...row }) => (
      { ...row, shared: shared_name !== null, device: shared_name ?? deviceLabel(user_agent) }));
    return card(devices.some((d) => d.waiting > 0), { devices });
  },
};

/** Every card on its own, one after the other: a query that fails takes only its own card with it. */
async function health(now = new Date()) {
  const cards = {};
  for (const [name, read] of Object.entries(CARDS)) {
    try {
      cards[name] = await read(now);
    } catch (err) {
      console.error(`[system] ${name}:`, describeError(err));
      cards[name] = { status: 'failed' };
    }
  }
  return { checked_at: now, ...cards };
}

module.exports = { health, missingMigrations };
