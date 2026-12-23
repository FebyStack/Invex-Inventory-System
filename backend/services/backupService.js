// The nightly backup: at BACKUP_HOUR (Manila) pg_dump writes the invex schema, encrypted on its way to the disk, into BACKUP_DIR.
// The file is read back before it counts. The first server that claims the night (backup_runs) makes it; one that starts later
// that day still does. What goes wrong is noted there and tells the super admin, in the bell and by push.
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const config = require('../src/config/env');
const backupModel = require('../models/backupModel');
const notificationModel = require('../models/notificationModel');
const pushModel = require('../models/pushModel');
const pushService = require('./pushService');
const realtimeService = require('./realtimeService');
const { run: runTool, version, misfit, restore } = require('./pgTools');
const { manilaToday, manilaTime, addDays, daysBetween } = require('./askTime');
const { BackupError, readKey, encrypt } = require('../src/utils/backupBox');
const { describeError } = require('../src/utils/describeError');
const { HttpError, withTransaction } = require('../src/utils/transaction');
const { hasDbConfig } = require('../src/config/db');

const MINUTE = 60_000;
const LONGEST = 45 * MINUTE; // after an hour it counts as stopped, whatever it does (backupModel.closeStopped)
const NOT_SET_UP_WAITS = 30; // minutes, for a server that has it all to go first
const APP = fs.realpathSync.native(path.resolve(__dirname, '../..'));
const FILE = /^invex-(\d{4}-\d\d-\d\d)(-\d{4}(?:\d\d)?)?\.dump\.enc$/;
const KEEP = 7; // files, however old
const TAKEN = 'There is a backup of this moment already.';
const GAP = 40; // days between two backups: more than that is a clock that is wrong, or was

const setUp = () => Boolean(config.backup.dir && config.backup.key);

const SAY = {
  ENOENT: 'The backup folder was not found. Is its disk connected?',
  EACCES: 'Invex may not write in the backup folder.',
  ENOSPC: 'The disk for the backups is full.',
  ABORT_ERR: 'The backup took too long and was stopped.',
};
Object.assign(SAY, { ENOTDIR: SAY.ENOENT, EPERM: SAY.EACCES, EROFS: SAY.EACCES, EDQUOT: SAY.ENOSPC });
const say = (err) => (err instanceof BackupError ? err.message : SAY[err.code] ?? 'Something went wrong. The log of the server says where.');

/** BACKUP_DIR, once it can be used. It is never made here: a disk that is not connected would fill the computer's own. */
async function folder() {
  const { dir } = config.backup;
  if (!dir) throw new BackupError('BACKUP_DIR is not set on this server.');
  if (!path.isAbsolute(dir)) throw new BackupError('BACKUP_DIR must be a full path, like /backups/invex.');
  const real = await fs.promises.realpath(dir);
  // Files of the app itself can be reached from the internet, or go with the next update.
  const inside = path.relative(APP, real);
  if (!inside.startsWith('..') && !path.isAbsolute(inside)) throw new BackupError('BACKUP_DIR must be outside the folder of Invex itself.');
  return real;
}

/** The names a backup made `at` may have, best first; the plain one only for the night's. */
function namesOf(at, plain) {
  const day = `invex-${manilaToday(at)}`;
  const time = manilaTime(at).replace(':', '');
  return [...(plain ? [day] : []), `${day}-${time}`, `${day}-${time}${at.toISOString().slice(17, 19)}`].map((name) => `${name}.dump.enc`);
}

/** Makes a file with the first of `names` that is free and reads it back. Returns { file, bytes, folder }. Stops when `lost` says so. */
async function make(names, lost) {
  const dir = await folder();
  const { key } = config.backup;
  readKey(key);
  const [tool, { version: server, tables }] = await Promise.all([version('pg_dump'), backupModel.database()]);
  const wrong = misfit('pg_dump', tool, server);
  if (wrong) throw new BackupError(wrong);

  const there = await fs.promises.readdir(dir);
  // The folder a disk is seen in can stay when the disk is gone; then this is the computer's own disk. The newest file is never deleted.
  if (!there.some((file) => FILE.test(file)) && await backupModel.wroteTo(config.backup.dir)) {
    throw new BackupError('The backup folder has none of the backups Invex made in it. Is its disk connected? For a new disk, or after a restore, copy the old backups to it first.');
  }
  // After a restore the database can lack a backup whose file is there. That file may be the only good one of its day.
  const name = names.find((free) => !there.includes(free));
  if (!name) throw new BackupError(TAKEN);
  // One backup runs at a time, so what is half done here is from a server that stopped.
  for (const left of there.filter((file) => /^\.invex-.*\.part$/.test(file))) await fs.promises.rm(path.join(dir, left));
  const part = path.join(dir, `.${name}.part`);
  const signal = AbortSignal.any([AbortSignal.timeout(LONGEST), lost]);
  const { child, ended } = runTool('pg_dump', ['--format=custom', '--schema=invex', '--no-password', '--lock-wait-timeout=60000'], { signal });
  try {
    await Promise.all([ended, pipeline(child.stdout, encrypt(key), fs.createWriteStream(part, { flags: 'wx', mode: 0o600, flush: true }), { signal })]);
    const list = await restore(part, key, ['--list'], { signal });
    if ((list.match(/ TABLE DATA invex /g) ?? []).length < tables) throw new BackupError('The backup does not hold every table.');
    const { size } = await fs.promises.stat(part);
    // A server on another database may have written here meanwhile.
    if (fs.existsSync(path.join(dir, name))) throw new BackupError(TAKEN);
    await fs.promises.rename(part, path.join(dir, name));
    return { file: name, bytes: size, folder: config.backup.dir };
  } catch (err) {
    child.kill();
    await fs.promises.rm(part, { force: true });
    if (lost.aborted) throw new BackupError('The connection to the database broke during this backup.');
    throw err;
  }
}

/**
 * Deletes files from more than BACKUP_KEEP_DAYS before the newest one that was there when `made` was made, but never the KEEP newest.
 * Nothing at all when that newest one is far from `made`: then the clock is wrong, or was. Returns that in words, else null.
 */
async function prune(made) {
  const files = (await fs.promises.readdir(config.backup.dir)).map((name) => FILE.exec(name)).filter(Boolean)
    .map(([name, day, time = '']) => ({ name, day, time })).sort((a, b) => (a.day + a.time < b.day + b.time ? 1 : -1));
  const today = FILE.exec(made)[1];
  const before = files.find((file) => file.name !== made)?.day;
  if (!before) return null;
  if (!(Math.abs(daysBetween(before, today)) <= GAP)) return `No old backup was deleted: the newest one before this is of ${before}. Check the clock of the server. If it is right and that date is not, move that file to another folder.`;
  const oldest = addDays(before < today ? before : today, -config.backup.keepDays);
  for (const { name, day } of files.slice(KEEP)) if (day < oldest) await fs.promises.rm(path.join(config.backup.dir, name));
  return null;
}

async function alert(message) {
  const n = await withTransaction((client) => notificationModel.remind(client, {
    type: 'BACKUP', severity: 'critical', dedup_key: 'BACKUP', title: 'Backup failed', body: message, link: '/system' }));
  realtimeService.broadcast({ type: 'notification:new', data: [n] }, null, 'system.view');
  await pushService.send(await pushModel.ofCapability('system.view'), { title: 'Backup failed', body: 'Open Invex to see why.', link: '/system', tag: 'backup' });
}

/** Makes the backup a run was claimed for and notes how it went. Never throws. */
async function work({ run: { id }, lock }, names) {
  let result;
  try {
    result = { ok: true, ...await make(names, lock.lost) };
  } catch (err) {
    result = { ok: false, message: say(err) };
    console.error('[backup] failed:', err instanceof BackupError ? err.message : describeError(err));
  }
  try {
    try { await backupModel.finish(id, result); } finally { await lock.release(); }
    if (!result.ok) return await alert(result.message);
    const solved = await notificationModel.resolve('BACKUP');
    if (solved.length) realtimeService.broadcast({ type: 'notification:read', data: { ids: solved } }, null, 'system.view');
    const kept = await prune(result.file);
    return kept && await backupModel.note(id, kept);
  } catch (err) {
    return console.error('[backup] not finished:', describeError(err));
  }
}

const closeStopped = async () => { if (await backupModel.closeStopped()) await alert('Not finished: the server stopped during this backup.'); };

/** Makes the backup of this night when it is time and nobody has. */
async function tick(now = new Date()) {
  await closeStopped();
  const [hour, minute] = manilaTime(now).split(':').map(Number);
  if (hour * 60 + minute < config.backup.hour * 60 + (setUp() ? 0 : NOT_SET_UP_WAITS)) return;
  const day = manilaToday(now);
  const mine = await backupModel.claim({ day, setUp: setUp() });
  if (mine) await work(mine, namesOf(now, true));
}

/** "Back up now": { run, done }. `done` resolves when it has ended, well or not. */
async function now(userId, at = new Date()) {
  await closeStopped();
  const mine = await backupModel.claim({ setUp: setUp(), userId });
  if (!mine) throw new HttpError(409, 'A backup is being made right now.', { code: 'BACKUP_RUNNING' });
  return { run: mine.run, done: work(mine, namesOf(at)) };
}

let timer = null;
/** Looks once a minute, and at once: a check that takes longer than that is not joined by a second one. */
function start() {
  if (timer || !hasDbConfig()) return;
  if (config.backup.hour === null) { // one that was started by hand here
    closeStopped().catch((err) => console.error('[backup] check failed:', describeError(err)));
    return;
  }
  let running = false;
  const check = async () => {
    if (running) return;
    running = true;
    try { await tick(); } catch (err) { console.error('[backup] check failed:', describeError(err)); } finally { running = false; }
  };
  timer = setInterval(check, MINUTE);
  void check();
  console.log(`[backup] every night from ${String(config.backup.hour).padStart(2, '0')}:00${setUp() ? '' : ', but BACKUP_DIR and BACKUP_KEY are not both set'}`);
}

module.exports = { tick, now, start, closeStopped };
