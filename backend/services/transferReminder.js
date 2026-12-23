// What the sites hear about a transfer without looking, in the bell and by push. Never what is in it.
const transferModel = require('../models/transferModel');
const notificationModel = require('../models/notificationModel');
const pushModel = require('../models/pushModel');
const pushService = require('./pushService');
const realtimeService = require('./realtimeService');
const { withTransaction } = require('../src/utils/transaction');
const { describeError } = require('../src/utils/describeError');

/** Puts one line about a transfer in the bell of a site, as new. */
const line = (client, { id }, site, key, title, body) => notificationModel.remind(client, {
  type: 'TRANSFER', dedup_key: `TRANSFER:${id}:${key}`, title: title.slice(0, 200), body, link: `/transfers/${id}`, location_id: site.id });

/** Shows a line to whoever has Invex open, and sends it to the phones that are not in `told` yet. `body`: when a locked phone may not show that of the bell. */
async function tell(id, alert, told, body = alert.body) {
  realtimeService.broadcast({ type: 'notification:new', data: [alert] }, alert.location_id, 'restock.alerts');
  const people = (await pushModel.forRestock(alert.location_id)).filter((s) => !told.has(s.id));
  people.forEach((s) => told.add(s.id));
  await pushService.send(people, { title: alert.title, body, link: alert.link, tag: `transfer-${id}` });
}

/**
 * A transfer that nobody received a day after it was sent: both sites and the admins are told, and again every day until it is
 * received or cancelled. restockService looks every minute.
 */
async function remind(now = new Date()) {
  const late = await withTransaction(async (client) => {
    const claimed = await transferModel.claimLate(client, now);
    for (const t of claimed) {
      t.alerts = [
        await line(client, t, t.to, t.to.id, `${t.to.name}: a transfer from ${t.from.name} is waiting`, 'Open Invex to receive it.'),
        await line(client, t, t.from, t.from.id, `${t.from.name}: ${t.to.name} has not received your transfer yet`, 'Ask them to receive it in Invex.'),
      ];
    }
    return claimed;
  });
  for (const { id, alerts } of late) {
    const told = new Set(); // an admin gets one message, not one for each site
    for (const alert of alerts) await tell(id, alert, told);
  }
}

const STOPPED = {
  declined: ({ from }) => `${from.name} declined your request`,
  withdrawn: ({ from }) => `your request to ${from.name} was withdrawn`,
  cancelled: ({ from }) => `the transfer from ${from.name} was cancelled`,
};
/** The site that waits for stock hears that it does not come. The line stays for a week, or until it is read (notificationModel). */
const stopped = (client, t, how, reason) => line(client, t, t.to, 'stopped', `${t.to.name}: ${STOPPED[how](t)}`, reason ? `Reason: ${reason}` : 'Nothing was sent.');

/** Tells it, once it is saved; not to whoever did it. The step does not wait for this, nor fail with it. */
async function tellStopped(id, alert, user) {
  try {
    await notificationModel.markRead(user, null, alert.id);
    await tell(id, alert, new Set((await pushModel.ofUser(user.id)).map((s) => s.id)), 'Open Invex to see it.');
  } catch (err) { console.error(`[transfer] ${id}:`, describeError(err)); }
}

module.exports = { remind, stopped, tellStopped };
