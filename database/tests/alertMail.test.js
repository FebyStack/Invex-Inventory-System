// The alert e-mails, sent to a small mail server of our own. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { addUser, setLevels, setStock } = require('./setup');
const { start } = require('./api');
const config = require('../../backend/src/config/env');
const { runScan } = require('../../backend/services/notificationService');

const mails = []; // { to: [addresses], header }
const box = net.createServer((socket) => {
  let mail; let text = null;
  const say = (line) => socket.write(`${line}\r\n`);
  say('220 test');
  let rest = '';
  socket.on('error', () => {});
  socket.on('data', (data) => {
    const lines = (rest + data).split('\r\n');
    rest = lines.pop();
    for (const line of lines) {
      if (text !== null) {
        if (line === '.') { mails.push({ ...mail, header: text.split('\n\n')[0] }); text = null; say('250 ok'); } else text += `${line}\n`;
      } else if (/^EHLO/.test(line)) say('250-test\r\n250 AUTH PLAIN LOGIN');
      else if (/^AUTH/.test(line)) say('235 ok');
      else if (/^MAIL/.test(line)) { mail = { to: [] }; say('250 ok'); } else if (/^RCPT TO:<(.*)>/.test(line)) {
        const [, to] = /<(.*)>/.exec(line);
        if (to.startsWith('gone')) say('550 nobody here'); else { mail.to.push(to); say('250 ok'); }
      } else if (line === 'DATA') { text = ''; say('354 go on'); } else if (line === 'QUIT') { say('221 bye'); socket.end(); } else say('250 ok');
    }
  });
});

let t;
before(async () => {
  t = await start();
  await new Promise((resolve) => { box.listen(0, '127.0.0.1', resolve); });
  Object.assign(config.smtp, { host: '127.0.0.1', port: box.address().port, secure: false, user: 'u', pass: 'p', from: 'Invex <invex@clinic.test>' });
});
after(async () => { box.close(); await t.stop(); });

test('everyone who gets the alerts gets their own message, whatever is in their name; one that fails stops no other', async () => {
  const { db, ids } = t;
  await db.query('UPDATE invex.users SET email = NULL');
  const name = async (id, full_name, email) => db.query('UPDATE invex.users SET full_name = $2, email = $3 WHERE id = $1', [id, full_name, email]);
  await name(ids.admin, 'Reyes, Maria <other@else.test>, "Zed"', 'maria@clinic.test');
  await name(ids.user, 'Boss\r\nBcc: third@else.test', 'boss@clinic.test');
  await name(await addUser(db, 'gone', 'admin', null), 'Gone', 'gone@clinic.test');
  await setStock(db, ids.widget, ids.storeA, 0);
  await setLevels(db, ids.widget, 5);

  const { error } = console;
  console.error = () => {};
  const { emailResult } = await runScan({ silent: true }).finally(() => { console.error = error; });
  assert.deepEqual(emailResult, { sent: true, recipients: 2 });
  assert.deepEqual(mails.map((m) => m.to).sort(), [['boss@clinic.test'], ['maria@clinic.test']]);
  for (const { to, header } of mails) {
    assert.doesNotMatch(header, /^(Bcc|Cc):/im);
    assert.equal(/maria@|gone@|boss@/g.exec(header.replaceAll(to[0], '')), null); // nobody else's address
  }
  assert.ok((await db.query('SELECT email_sent_at FROM invex.notifications')).rows.every((n) => n.email_sent_at));
});
