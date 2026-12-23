// The nightly backup: when, once, what it looks like, what goes wrong, and that it can be put back. The clock is a parameter.
// Needs pg_dump and pg_restore on the path, as new as the local server. Run: pnpm test
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('pg');
const { DB, addUser, signIn } = require('./setup');
const { start } = require('./api');
const { pushBox } = require('./pushBox');
const { jpeg } = require('./photos');
const config = require('../../backend/src/config/env');
const { pool } = require('../../backend/src/config/db');
const backupService = require('../../backend/services/backupService');
const { encrypt, decrypt } = require('../../backend/src/utils/backupBox');
const { runScan } = require('../../backend/services/notificationService');
const { manilaToday, addDays } = require('../../backend/services/askTime');

const { misfit } = require('../../backend/services/pgTools');

const root = path.resolve(__dirname, '../..');
const KEY = randomBytes(32).toString('hex');
const COPY = `${DB.database}_copy`;

test('the tools have to be as new as the database, and an older database needs its own: what it cannot put back is no backup', () => {
  for (const [tool, server] of [[18, 18], [18, 17], [17, 17], [16, 15], [15, 15]]) assert.equal(misfit('pg_dump', tool, server), null, `${tool} on ${server}`);
  for (const [tool, server] of [[17, 18], [15, 16], [17, 15], [18, 16], [NaN, 18]]) assert.match(misfit('pg_dump', tool, server), /does not fit/, `${tool} on ${server}`);
});

let t; let db; let ids; let box; let dir; const token = {};
const at = (time, day = 0) => new Date(`${addDays(manilaToday(), day)}T${time}+08:00`);
const tick = (time, day) => backupService.tick(at(time, day));
const today = () => manilaToday();
const files = () => fs.readdirSync(dir).sort();
const runs = async () => (await db.query('SELECT day::text AS day, set_up, ok, bytes::int AS bytes, file, message, finished_at IS NOT NULL AS finished FROM invex.backup_runs ORDER BY id')).rows;
const last = async () => (await runs()).at(-1);
const bell = async (who) => (await t.call(token[who], 'GET', '/notifications')).body.data.filter((n) => n.type === 'BACKUP').map((n) => `${n.title}: ${n.body}`);
/** Runs `work` and gives back what was printed meanwhile. */
async function printed(work) {
  const real = {}; const lines = [];
  for (const how of ['log', 'error', 'warn', 'info']) { real[how] = console[how]; console[how] = (...a) => lines.push(a.map(String).join(' ')); }
  try { await work(); } finally { Object.assign(console, real); }
  return lines.join('\n');
}
/** Puts a program of our own in front of the real ones. */
function pretend(name, script) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'invex-bin-'));
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return bin;
}
async function withPath(value, work) {
  const real = process.env.PATH;
  process.env.PATH = value;
  try { return await work(); } finally { process.env.PATH = real; }
}
const through = async (stream, chunks) => {
  const out = [];
  stream.on('data', (chunk) => out.push(chunk));
  const done = new Promise((resolve, reject) => { stream.on('end', resolve).on('error', reject); });
  for (const chunk of chunks) stream.write(chunk);
  stream.end();
  await done;
  return Buffer.concat(out);
};
const pieces = (bytes, size) => Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) => bytes.subarray(i * size, (i + 1) * size));

before(async () => {
  t = await start();
  // Another time zone than the server's own: columns without one were written in it, so a copy needs it too.
  await t.db.query(`ALTER DATABASE ${DB.database} SET timezone TO 'America/Lima'`);
  t.db = new Client(DB);
  await t.db.connect();
  ({ db, ids } = t);
  box = await pushBox();
  token.boss = await signIn(db, ids.user);
  token.admin = await signIn(db, ids.admin);
  token.staff = await signIn(db, await addUser(db, 'staff-a', 'staff', ids.storeA));
  for (const who of Object.keys(token)) assert.equal((await t.call(token[who], 'POST', '/push/subscribe', box.subscribe(who))).status, 200);
  for (const side of ['front', 'back']) {
    const image = jpeg({ mark: `PICTURE-${side}`, bytes: 60_000 });
    await db.query(`INSERT INTO invex.product_photos (product_id, side, image, thumb) VALUES ($1, $2, $3, $4)`, [ids.widget, side, image, jpeg({ mark: 'SMALL' })]);
  }
});
after(async () => {
  execFileSync('dropdb', ['-h', DB.host, '-p', String(DB.port), '-U', DB.user, '--if-exists', '--force', COPY]);
  await box.stop();
  await db.end();
  await t.stop();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'invex-backup-'));
  config.backup = { hour: 2, dir, key: KEY, keepDays: 30 };
  await db.query('DELETE FROM invex.backup_runs; DELETE FROM invex.notifications');
  box.got.length = 0;
});

// ---------------------------------------------------------------- the file

test('what goes in comes out again, whatever the size and however it arrives', async () => {
  for (const length of [0, 1, 15, 16, 17, 4096, 100_001]) {
    const plain = randomBytes(length);
    const file = await through(encrypt(KEY), pieces(plain, 777));
    assert.equal(file.length, 44 + length + 16);
    for (const size of [1000, 65_536]) assert.deepEqual(await through(decrypt(KEY), pieces(file, size)), plain);
  }
  const small = await through(encrypt(KEY), [Buffer.from('abc')]);
  assert.equal(String(await through(decrypt(KEY), pieces(small, 1))), 'abc');
  assert.notDeepEqual(await through(encrypt(KEY), [Buffer.from('abc')]), small, 'never the same twice');
});

test('another key, one changed byte anywhere, or an end that is missing: it does not open, and says which', async () => {
  const file = await through(encrypt(KEY), [randomBytes(500)]);
  const open = (bytes, key = KEY) => through(decrypt(key), pieces(bytes, 100));
  await assert.rejects(open(file, randomBytes(32).toString('hex')), /another BACKUP_KEY/);
  for (let i = 0; i < file.length; i += 1) {
    const changed = Buffer.from(file);
    changed[i] ^= 1;
    await assert.rejects(open(changed), i < 7 ? /not an Invex backup/ : i < 8 ? /newer version/ : i < 24 || (i >= 36 && i < 44) ? /another BACKUP_KEY/ : /damaged or cut off/, `byte ${i}`);
  }
  for (const length of [8, 43, 44, 59, 60, 300, file.length - 1]) await assert.rejects(open(file.subarray(0, length)), /damaged or cut off/, `${length} bytes`);
  await assert.rejects(open(Buffer.concat([file, Buffer.from('x')])), /damaged or cut off/);
  for (const bytes of [Buffer.alloc(0), Buffer.from('PGDMP'), randomBytes(300)]) await assert.rejects(open(bytes), /not an Invex backup/);
});

// ---------------------------------------------------------------- when

test('once a night, from 02:00 in Manila', async () => {
  await tick('01:59:00');
  assert.deepEqual([await runs(), files()], [[], []]);
  await tick('02:00:10');
  await tick('02:01:10');
  await tick('23:59:00');
  const name = `invex-${today()}.dump.enc`;
  const [run, ...more] = await runs();
  const { size, mode } = fs.statSync(path.join(dir, name));
  assert.deepEqual([run, more], [{ day: today(), set_up: true, ok: true, bytes: size, file: name, message: null, finished: true }, []]);
  assert.deepEqual(files(), [name]);
  assert.equal(mode & 0o777, 0o600);
  assert.ok(size > 1000);
  const bytes = fs.readFileSync(path.join(dir, name));
  for (const word of ['PGDMP', 'PICTURE', 'WIDGET', 'staff-a', KEY]) assert.equal(bytes.includes(word), false, word);
  await tick('02:00:00', 1);
  assert.deepEqual(files(), [name, `invex-${addDays(today(), 1)}.dump.enc`]);
  assert.deepEqual([box.got.length, await bell('boss')], [0, []], 'nobody is disturbed when it went well');
});

test('a server that starts at 9 still makes tonight\'s, and four at the same moment make one', async () => {
  await Promise.all([1, 2, 3, 4].map(() => tick('09:12:00')));
  assert.deepEqual([(await runs()).length, files().length], [1, 1]);
});

test('BACKUP_HOUR moves it, and a night somebody asks for one has both', async () => {
  config.backup.hour = 5;
  await tick('04:59:00');
  assert.equal((await runs()).length, 0);
  await (await backupService.now(ids.user, at('04:30:00'))).done;
  await tick('05:00:00');
  assert.deepEqual(files(), [`invex-${today()}-0430.dump.enc`, `invex-${today()}.dump.enc`]);
});

test('a server without a key or folder waits half an hour, then says so once; one that has them still makes the backup', async () => {
  config.backup.dir = '';
  await tick('02:29:00');
  assert.equal((await runs()).length, 0);
  await printed(async () => { await tick('02:30:00'); await tick('02:31:00'); });
  assert.deepEqual(await runs(), [{ day: today(), set_up: false, ok: false, bytes: null, file: null, message: 'BACKUP_DIR is not set on this server.', finished: true }]);
  assert.deepEqual(box.got.map((g) => g.name), ['boss']);
  assert.equal((await bell('boss')).length, 1);
  config.backup.dir = dir;
  await tick('02:32:00');
  assert.deepEqual([(await last()).ok, files().length, await bell('boss')], [true, 1, []]);
  config.backup.key = '';
  await tick('09:00:00');
  assert.equal((await runs()).length, 2, 'there is one already');
});

const put = (...names) => names.forEach((name) => fs.writeFileSync(path.join(dir, name), 'x'));
const night = (day) => `invex-${addDays(today(), day)}.dump.enc`;
const nights = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => night(from + i));

test('files older than 30 days go, only after a good backup, and nothing else in the folder does', async () => {
  const kept = [...nights(-30, -1), 'notes.txt', 'invex-2020-01-01.dump.enc.txt'];
  put(night(-31), `invex-${addDays(today(), -400)}-1530.dump.enc`, `invex-${addDays(today(), -33)}-153012.dump.enc`, ...kept);
  await printed(() => withPath('/nowhere', () => tick('02:00:00')));
  assert.ok(files().includes(night(-31)), 'a failed night deletes nothing');
  await (await backupService.now(ids.user, at('10:00:00'))).done;
  assert.deepEqual(files(), [...kept, `invex-${today()}-1000.dump.enc`].sort());
  fs.utimesSync(path.join(dir, night(-1)), 0, 0);
  config.backup.keepDays = 1;
  await tick('02:00:00', 1);
  assert.deepEqual(files(), [...nights(-5, -1), night(1), `invex-${today()}-1000.dump.enc`, 'invex-2020-01-01.dump.enc.txt', 'notes.txt'].sort(), 'the last 7 days with a backup stay');
});

test('whatever the clock says and for how long, the last 30 nights stay', async () => {
  for (const ahead of [365, 38, -365]) {
    fs.readdirSync(dir).forEach((file) => fs.rmSync(path.join(dir, file)));
    await db.query('DELETE FROM invex.backup_runs');
    put(...nights(-45, -1));
    for (let i = 0; i < 4; i += 1) await tick('02:00:00', ahead + i);
    const wrong = nights(ahead, ahead + 3);
    assert.deepEqual(files(), [...(ahead > 0 ? nights(-26, -1) : nights(-45, -1)), ...wrong].sort(), `${ahead} days`);
    // Right again: what is dated later is left alone and does not push out the real ones.
    await tick('02:00:00');
    assert.ok([...nights(-26, 0), ...(ahead > 0 ? wrong : [])].every((file) => files().includes(file)), `${ahead} days, then right`);
  }
});

test('files with a date that is still to come: the System page says so until they are gone', async () => {
  put(...nights(-3, -1), night(20), night(365));
  await tick('02:00:00');
  assert.deepEqual(files(), [...nights(-3, 0), night(20), night(365)].sort());
  const seen = await health();
  assert.deepEqual([seen.status, seen.last_good.ok], ['check', true]);
  assert.match(seen.last_good.message, new RegExp(`^2 files in the backup folder have a date that is still to come, up to ${addDays(today(), 365)}\\. .*clock`));
  fs.rmSync(path.join(dir, night(20)));
  fs.rmSync(path.join(dir, night(365)));
  await tick('02:00:00', 1);
  assert.equal((await last()).message, null);
});

test('two servers with one folder do not touch the half file of each other, and both nights are made', async () => {
  const old = '.invex-1.part'; const theirs = `.${night(0)}.part`;
  put(old, theirs);
  fs.utimesSync(path.join(dir, old), Date.now() / 1000 - 3601, Date.now() / 1000 - 3601);
  // The other one, on another database, ends first: while ours is still being written.
  const real = execFileSync('which', ['pg_dump'], { encoding: 'utf8' }).trim();
  const slow = pretend('pg_dump', `if [ "$1" != --version ]; then touch "${dir}/${night(0)}"; fi\nexec "${real}" "$@"`);
  await withPath(`${slow}:${process.env.PATH}`, () => tick('02:07:00'));
  assert.deepEqual([(await last()).ok, (await last()).file], [true, `invex-${today()}-0207.dump.enc`], (await last()).message);
  assert.deepEqual(files(), [theirs, `invex-${today()}-0207.dump.enc`, night(0)].sort());
  assert.equal(fs.readFileSync(path.join(dir, theirs), 'utf8'), 'x');
});

test('a file that is there is never replaced: the new one gets the time in its name', async () => {
  const taken = [night(0), `invex-${today()}-0930.dump.enc`];
  put(...taken);
  const mine = async (name) => { assert.deepEqual([(await last()).ok, (await last()).file], [true, name], (await last()).message); };
  await tick('02:07:00');
  await mine(`invex-${today()}-0207.dump.enc`);
  await (await backupService.now(ids.user, at('09:30:41'))).done;
  await mine(`invex-${today()}-093041.dump.enc`);
  assert.equal(files().length, 4);
  for (const name of taken) assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), 'x');
  await printed(async () => (await backupService.now(ids.user, at('09:30:41'))).done);
  assert.deepEqual([(await last()).ok, (await last()).message, files().length], [false, 'There is a backup of this moment already.', 4]);
});

test('after a restore the first backup, too, sees that its disk is missing', async () => {
  // As the restore leaves it: a good run, of a folder that is not known any more.
  const restored = () => db.query(`INSERT INTO invex.backup_runs (finished_at, ok, file) VALUES (now(), TRUE, 'x')`);
  await restored();
  await printed(async () => (await backupService.now(ids.user)).done);
  assert.match((await last()).message, /none of the backups .* disk connected\? .*after a restore, copy the old backups to it first/);
  assert.deepEqual(files(), []);
  put(night(-1));
  await (await backupService.now(ids.user)).done;
  assert.equal((await last()).ok, true, (await last()).message);
  config.backup.dir = path.join(dir, 'new');
  fs.mkdirSync(config.backup.dir);
  await (await backupService.now(ids.user)).done;
  assert.equal((await last()).ok, true, 'from then on another folder may start empty');
});

// ---------------------------------------------------------------- what goes wrong

test('every failure is noted in plain words, reaches the super admin only, and leaves no file behind', async () => {
  const old = pretend('pg_dump', 'echo "pg_dump (PostgreSQL) 9.6.1"');
  const broken = pretend('pg_dump', 'if [ "$1" = --version ]; then echo "pg_dump (PostgreSQL) 99.1"; exit; fi\nprintf PGDMP\necho "pg_dump: error: query failed for $PGPASSWORD" >&2; exit 1');
  const noList = pretend('pg_restore', 'cat > /dev/null');
  const shut = fs.mkdtempSync(path.join(os.tmpdir(), 'invex-shut-'));
  fs.chmodSync(shut, 0o500);
  const file = path.join(dir, 'a-file');
  fs.writeFileSync(file, 'x');
  const inside = path.join(root, 'frontend');
  const real = process.env.PATH;
  const { password } = pool.options;
  pool.options.password = 'db-password-1';
  const cases = [
    [{ dir: '' }, real, 'BACKUP_DIR is not set on this server.'],
    [{ key: '' }, real, 'BACKUP_KEY is not set on this server.'],
    [{ key: 'abc' }, real, 'BACKUP_KEY must be 64 characters: 0 to 9 and a to f.'],
    [{ dir: 'backups' }, real, 'BACKUP_DIR must be a full path, like /backups/invex.'],
    [{ dir: path.join(dir, 'gone') }, real, 'The backup folder was not found. Is its disk connected?'],
    [{ dir: file }, real, 'The backup folder was not found. Is its disk connected?'],
    [{ dir: shut }, real, 'Invex may not write in the backup folder.'],
    [{ dir: inside }, real, 'BACKUP_DIR must be outside the folder of Invex itself.'],
    [{}, '/nowhere', 'pg_dump is not installed on this server.'],
    [{}, `${old}:${real}`, /^pg_dump 9 does not fit the database \(\d+\)\. Install the PostgreSQL \d+ tools on this computer\.$/],
    [{}, `${broken}:${real}`, 'pg_dump stopped: query failed for …'],
    [{}, `${noList}:${real}`, 'The backup does not hold every table.'],
  ];
  for (const [change, where, message] of cases) {
    config.backup = { hour: 2, dir, key: KEY, keepDays: 30, ...change };
    box.got.length = 0;
    const log = await printed(async () => { await withPath(where, async () => (await backupService.now(ids.user)).done); });
    const run = await last();
    if (message instanceof RegExp) assert.match(run.message, message); else assert.equal(run.message, message);
    assert.deepEqual([run.ok, run.finished, run.file, run.bytes], [false, true, null, null], run.message);
    assert.match(log, /^\[backup\] failed: /);
    for (const secret of [KEY, 'db-password-1']) assert.equal((log + JSON.stringify(run)).includes(secret), false);
    assert.deepEqual(files(), ['a-file'], run.message);
    assert.deepEqual(box.got.map((g) => [g.name, g.message]), [['boss', { title: 'Backup failed', body: 'Open Invex to see why.', link: '/system', tag: 'backup' }]]);
    assert.deepEqual([await bell('boss'), await bell('admin'), await bell('staff')], [[`Backup failed: ${run.message}`], [], []]);
  }
  pool.options.password = password;
  assert.deepEqual(fs.readdirSync(inside).filter((name) => /part|enc/.test(name)), []);
  await runScan({ silent: true });
  assert.equal((await bell('boss')).length, 1, 'the scan of the stock leaves it alone');
  config.backup = { hour: 2, dir, key: KEY, keepDays: 30 };
  const socket = await t.openSocket(token.boss);
  await tick('02:00:00');
  assert.deepEqual([(await last()).ok, await bell('boss')], [true, []]);
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  assert.ok(socket.messages.some((m) => m.type === 'notification:read'));
});

test('the password and the key are not on a command line, and the programs never get the key', async () => {
  const spy = (name) => `real=$(PATH="$REST" command -v ${name}); echo "${name} $*" >> "${dir}/args"; env >> "${dir}/env"; exec "$real" "$@"`;
  const bin = pretend('pg_dump', spy('pg_dump').replaceAll('$REST', process.env.PATH));
  fs.writeFileSync(path.join(bin, 'pg_restore'), `#!/bin/sh\n${spy('pg_restore').replaceAll('$REST', process.env.PATH)}\n`, { mode: 0o755 });
  const { password } = pool.options;
  pool.options.password = 'db-password-1';
  process.env.BACKUP_KEY = KEY;
  try { await withPath(`${bin}:${process.env.PATH}`, () => tick('02:00:00')); } finally { pool.options.password = password; delete process.env.BACKUP_KEY; }
  assert.equal((await last()).ok, true, (await last()).message);
  const [args, env] = ['args', 'env'].map((name) => fs.readFileSync(path.join(dir, name), 'utf8'));
  assert.match(args, /pg_dump .*--schema=invex/);
  assert.match(args, /pg_restore --list/);
  assert.doesNotMatch(args, /db-password-1/);
  assert.match(env, /^PGPASSWORD=db-password-1$/m);
  assert.equal((args + env).includes(KEY), false);
  assert.doesNotMatch(env, /JWT_SECRET/);
});

const STOPPED = 'Not finished: the server stopped during this backup.';
const health = async () => (await t.call(token.boss, 'GET', '/system/health')).body.data.backup;
/** A second server: it starts the backup of tonight with a pg_dump that never ends. Resolves, to a way to kill it, once it is at it. */
async function otherServer(call = `tick(new Date('${today()}T02:00:00+08:00'))`) {
  const started = path.join(dir, 'started');
  const bin = pretend('pg_dump', `if [ "$1" = --version ]; then PATH="${process.env.PATH}" exec pg_dump --version; fi\ntouch "${started}"; exec sleep 60`);
  const child = spawn(process.execPath, ['-e', `require('./backend/services/backupService').${call}`], { cwd: root, stdio: 'ignore',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, BACKUP_KEY: KEY, BACKUP_DIR: dir, BACKUP_HOUR: '2' } });
  for (let i = 0; i < 200 && !fs.existsSync(started); i += 1) await new Promise((resolve) => { setTimeout(resolve, 50); });
  assert.ok(fs.existsSync(started), 'the other server did not start');
  fs.rmSync(started);
  return async (signal) => {
    const gone = new Promise((resolve) => { child.on('exit', resolve); });
    child.kill(signal);
    await gone;
    await new Promise((resolve) => { setTimeout(resolve, 200); }); // the database hears of it
  };
}

test('a server that stops during a backup: noted at the next look, and that night is made after all', async () => {
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    await db.query('DELETE FROM invex.backup_runs; DELETE FROM invex.notifications');
    const kill = await otherServer();
    // While it runs nobody closes it, takes the night or starts another one.
    await tick('02:01:00');
    assert.equal((await t.call(token.boss, 'POST', '/system/backup')).body.code, 'BACKUP_RUNNING');
    assert.ok((await health()).running);
    await db.query(`UPDATE invex.backup_runs SET started_at = now() - INTERVAL '40 minutes'`);
    await tick('02:02:00');
    assert.deepEqual((await runs()).map((r) => r.finished), [false], signal);
    await kill(signal);
    const seen = await health();
    assert.deepEqual([seen.running, seen.status, seen.last.ok, seen.last.manual, seen.last.message], [null, 'check', false, false, STOPPED]);
    assert.deepEqual(await bell('boss'), [`Backup failed: ${STOPPED}`]);
    await tick('02:03:00');
    await tick('02:04:00');
    assert.deepEqual((await runs()).map((r) => [r.day, r.ok]), [[today(), false], [today(), true]]);
    const [part, made] = files(); // the half file goes with a backup that is made an hour later
    assert.deepEqual([made, files().length, await bell('boss')], [`invex-${today()}.dump.enc`, 2, []]);
    assert.match(part, /^\.invex-.*\.part$/);
    [part, made].forEach((file) => fs.rmSync(path.join(dir, file)));
  }
});

test('after a server that stopped, Back up now works at once', async () => {
  await (await otherServer(`now(${ids.user})`))('SIGKILL');
  await (await backupService.now(ids.user)).done;
  assert.deepEqual((await runs()).map((r) => [r.ok, r.message]), [[false, STOPPED], [true, null]]);
});

test('a night during which the server stops again and again is tried three times', async () => {
  for (let i = 1; i <= 4; i += 1) {
    await db.query('INSERT INTO invex.backup_runs (day) SELECT $1 WHERE $2 < 4', [today(), i]);
    await tick('01:59:00');
    assert.equal((await runs()).filter((r) => r.message === STOPPED).length, Math.min(i, 3));
  }
  await tick('02:00:00');
  assert.equal((await runs()).length, 3);
});

test('a server without a connection to the database for its backup stops it, and says so', async () => {
  const slow = pretend('pg_dump', `if [ "$1" = --version ]; then PATH="${process.env.PATH}" exec pg_dump --version; fi\nexec sleep 60`);
  await printed(() => withPath(`${slow}:${process.env.PATH}`, async () => {
    const { done } = await backupService.now(ids.user);
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    await db.query(`SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
    await done;
  }));
  assert.deepEqual([(await last()).ok, (await last()).message], [false, 'The connection to the database broke during this backup.']);
});

test('a folder that lost its backups is not written to: its disk is not there', async () => {
  await tick('02:00:00');
  fs.rmSync(path.join(dir, files()[0]));
  await printed(async () => (await backupService.now(ids.user)).done);
  assert.match((await last()).message, /^The backup folder has none of the backups .* disk connected\?/);
  assert.deepEqual([files(), (await health()).status], [[], 'check']);
  config.backup.dir = path.join(dir, 'new');
  fs.mkdirSync(config.backup.dir);
  await (await backupService.now(ids.user)).done;
  assert.equal((await last()).ok, true, 'another folder starts empty');
});

test('a database that cannot be reached does not stop the server', async () => {
  const { query } = pool;
  pool.query = () => Promise.reject(Object.assign(new Error('no'), { code: 'ECONNREFUSED' }));
  try { await assert.rejects(tick('02:00:00'), /no/); } finally { pool.query = query; } // start() catches it, as the restock messages do
});

// ---------------------------------------------------------------- by hand

test('Back up now: answers at once, one at a time, and says who asked', async () => {
  const [one, two] = await Promise.all([1, 2].map(() => t.call(token.boss, 'POST', '/system/backup')));
  const [yes, no] = one.status === 202 ? [one, two] : [two, one];
  assert.deepEqual([yes.status, yes.body.data.ok, yes.body.data.manual], [202, null, true]);
  assert.deepEqual([no.status, no.body.code], [409, 'BACKUP_RUNNING']);
  const block = async () => (await t.call(token.boss, 'GET', '/system/health')).body.data.backup;
  let seen;
  for (let i = 0; i < 100 && (!seen || seen.running); i += 1) { seen = await block(); await new Promise((resolve) => { setTimeout(resolve, 50); }); }
  assert.deepEqual([seen.running, seen.last.ok, seen.last_good.id, seen.status], [null, true, yes.body.data.id, 'ok']);
  assert.match(seen.last_good.file, /^invex-\d{4}-\d\d-\d\d-\d{4}\.dump\.enc$/);
  assert.equal(typeof seen.last_good.bytes, 'number');
  const { rows } = await db.query(`SELECT user_id FROM invex.activity_logs WHERE action = 'BACKUP_NOW'`);
  assert.deepEqual(rows, [{ user_id: ids.user }]);
});

// ---------------------------------------------------------------- putting it back

const script = (args, env = {}) => spawnSync(process.execPath, [path.join(root, 'scripts/restore-backup.js'), ...args], {
  cwd: root, encoding: 'utf8', timeout: 60_000,
  env: { ...process.env, BACKUP_KEY: KEY, ...env },
});
const pg = (cmd, ...args) => execFileSync(cmd, ['-h', DB.host, '-p', String(DB.port), '-U', DB.user, ...args], { encoding: 'utf8' });
const counts = async (client) => {
  const { rows } = await client.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'invex' ORDER BY 1`);
  const out = {};
  for (const { tablename } of rows) out[tablename] = (await client.query(`SELECT count(*)::int AS n FROM invex."${tablename}"`)).rows[0].n;
  return out;
};

test('restore: only into an empty database that is named, never the one Invex uses; then everything is back', async () => {
  await tick('02:00:00');
  const file = path.join(dir, files()[0]);
  const refuse = (args, message, env) => {
    const r = script(args, env);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, message);
    assert.equal((r.stdout + r.stderr).includes(KEY), false);
  };
  const wrong = randomBytes(32).toString('hex');
  refuse([], /Usage/);
  refuse([file], /Usage/);
  refuse([file, COPY, '--force'], /Usage/);
  refuse([file, `host=elsewhere dbname=${COPY}`, '--yes'], /name of a database/);
  refuse([file, DB.database, '--yes'], /database Invex uses/);
  refuse([file, COPY, '--yes'], /no database called/);
  refuse([path.join(dir, 'gone'), COPY, '--yes'], /not found/);
  refuse([dir, COPY, '--yes'], /is a folder, not a backup/);
  refuse([file, COPY, '--yes'], /BACKUP_KEY/, { BACKUP_KEY: '' });

  pg('createdb', COPY);
  const copy = new Client({ ...DB, database: COPY });
  await copy.connect();
  const empty = async () => (await copy.query(`SELECT count(*)::int AS n FROM pg_namespace WHERE nspname = 'invex'`)).rows[0].n === 0;
  const asked = script([file, COPY]);
  assert.equal(asked.status, 0, asked.stderr);
  assert.match(asked.stdout, /Nothing was changed/);
  assert.ok(await empty());

  refuse([file, COPY, '--yes'], /another BACKUP_KEY/, { BACKUP_KEY: wrong });
  const bytes = fs.readFileSync(file);
  const bad = path.join(dir, 'bad');
  fs.writeFileSync(bad, bytes.subarray(0, bytes.length - 5000));
  refuse([bad, COPY, '--yes'], /damaged or cut off/);
  bytes[bytes.length >> 1] ^= 1;
  fs.writeFileSync(bad, bytes);
  refuse([bad, COPY, '--yes'], /damaged or cut off/);
  assert.ok(await empty(), 'a file that is not whole writes nothing');
  await copy.query('CREATE TABLE mine (id int)');
  refuse([file, COPY, '--yes'], /not empty/);
  await copy.query('DROP TABLE mine');

  const r = script([file, COPY, '--yes']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Pieces in stock: 15/);
  // The run that made the file was still open when the picture of the database was taken.
  // It was made then, not now; and the folder of the copy may be a new one.
  const made = (await db.query('SELECT started_at FROM invex.backup_runs')).rows[0].started_at;
  assert.deepEqual((await copy.query('SELECT ok, message, finished_at, folder FROM invex.backup_runs')).rows, [{ ok: true, message: null, finished_at: made, folder: null }]);
  const [here, there] = [await counts(db), await counts(copy)];
  assert.deepEqual(there, { ...here, sessions: 0, push_subscriptions: 0 }, 'everybody signs in again (restoreWaiting.test.js)');
  assert.ok(Object.keys(there).length > 30);
  for (const sql of [
    'SELECT product_id, location_id, quantity, low_level, fill_level FROM invex.product_stock ORDER BY id',
    'SELECT product_id, side, md5(image) AS image, md5(thumb) AS thumb FROM invex.product_photos ORDER BY 1, 2',
    'SELECT * FROM invex.users ORDER BY id',
    `SELECT proname, md5(prosrc), array(SELECT unnest(COALESCE(proacl, acldefault('f', proowner)))::text ORDER BY 1) AS acl FROM pg_proc WHERE pronamespace = 'invex'::regnamespace ORDER BY 1, 2`,
    `SELECT relname, relkind, array(SELECT unnest(COALESCE(relacl, acldefault(CASE relkind WHEN 'S' THEN 's' ELSE 'r' END::"char", relowner)))::text ORDER BY 1) AS acl FROM pg_class WHERE relnamespace = 'invex'::regnamespace AND relname <> 'product_codes_seq' ORDER BY 1`,
    `SELECT tgname, tgrelid::regclass::text, tgenabled FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1, 2`,
    // PostgreSQL puts the casts in another place after a dump: the rule is the same.
    `SELECT conname, regexp_replace(pg_get_constraintdef(oid), '::(text|character varying)(\\[\\])?|[()]', '', 'g') AS def FROM pg_constraint WHERE connamespace = 'invex'::regnamespace ORDER BY 1, 2`,
  ]) assert.deepEqual((await copy.query(sql)).rows, (await db.query(sql)).rows, sql);

  refuse([file, COPY, '--yes'], /not empty/);
  await copy.end();
  const later = new Client({ ...DB, database: COPY });
  await later.connect();
  const moment = 'SELECT max(created_at::timestamptz) AS at FROM invex.products';
  assert.deepEqual((await later.query(moment)).rows, (await db.query(moment)).rows);
  assert.equal((await later.query('SHOW timezone')).rows[0].TimeZone, 'America/Lima');
  await later.end();
});
