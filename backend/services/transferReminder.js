// A transfer that nobody received a day after it was sent: both sites and the admins are told, in the bell and by push, and
// again every day until it is received or cancelled. Never what is in it. restockService looks every minute.
const transferModel = require('../models/transferModel');
const notificationModel = require('../models/notificationModel');
const pushModel = require('../models/pushModel');
const pushService = require('./pushService');
const realtimeService = require('./realtimeService');
const { withTransaction } = require('../src/utils/transaction');

async function remind(now = new Date()) {
  const late = await withTransaction(async (client) => {
    const claimed = await transferModel.claimLate(client, now);
    for (const t of claimed) {
      t.alerts = [];
      for (const [site, title, body] of [
        [t.to, `${t.to.name}: a transfer from ${t.from.name} is waiting`, 'Open Invex to receive it.'],
        [t.from, `${t.from.name}: ${t.to.name} has not received your transfer yet`, 'Ask them to receive it in Invex.'],
      ]) {
        t.alerts.push(await notificationModel.remind(client, {
          type: 'TRANSFER', dedup_key: `TRANSFER:${t.id}:${site.id}`, title, body, link: `/transfers/${t.id}`, location_id: site.id }));
      }
    }
    return claimed;
  });
  for (const { id, alerts } of late) {
    const told = new Set(); // an admin gets one message, not one for each site
    for (const alert of alerts) {
      realtimeService.broadcast({ type: 'notification:new', data: [alert] }, alert.location_id, 'restock.alerts');
      const people = (await pushModel.forRestock(alert.location_id)).filter((s) => !told.has(s.id));
      people.forEach((s) => told.add(s.id));
      await pushService.send(people, { title: alert.title, body: alert.body, link: alert.link, tag: `transfer-${id}` });
    }
  }
}

module.exports = { remind };
