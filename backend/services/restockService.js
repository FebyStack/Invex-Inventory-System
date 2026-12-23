// The hourly restock message: every full hour (Manila) from opening to closing, a site with something to order tells its
// people and the admins, in the bell and by push. The first server that claims a site's hour (restock_sends) sends it; one that
// starts late in the hour still does. What was claimed is never sent again, also when the server stopped half way.
const restockModel = require('../models/restockModel');
const notificationModel = require('../models/notificationModel');
const pushModel = require('../models/pushModel');
const pushService = require('./pushService');
const transferReminder = require('./transferReminder');
const realtimeService = require('./realtimeService');
const { manilaToday } = require('./askTime');
const { withTransaction } = require('../src/utils/transaction');
const { hasDbConfig } = require('../src/config/db');
const { describeError } = require('../src/utils/describeError');

const MINUTE = 60_000;

const toOrder = (items) => `${items} item${items === 1 ? '' : 's'} to order`;
const title = ({ location_name, items }) => `${location_name}: ${toOrder(items)}`;

/** Is a site open at `at` ('09:00')? Opening and closing count too; one that closes before it opens is open past midnight. */
const isOpen = (at, { open_time, close_time }) => (open_time <= close_time
  ? at >= open_time && at <= close_time : at >= open_time || at <= close_time);

async function send(site, hour, today) {
  const sent = await withTransaction(async (client) => {
    const [waiting] = await restockModel.waiting(today, site.id, client);
    if (!await restockModel.claim(client, site.id, hour, waiting?.items ?? 0) || !waiting) return null;
    const alert = await notificationModel.remind(client, {
      type: 'RESTOCK', dedup_key: `RESTOCK:${site.id}`, title: title(waiting), body: 'Open the restock list to see them.', link: '/restock', location_id: site.id });
    return { alert, items: waiting.items };
  });
  if (!sent) return;
  realtimeService.broadcast({ type: 'notification:new', data: [sent.alert] }, site.id, 'restock.alerts');
  // Without the site: a locked phone shows it to anyone.
  const result = await pushService.send(await pushModel.forRestock(site.id),
    { title: toOrder(sent.items), body: 'Open Invex to see the list.', link: '/restock', tag: `restock-${site.id}` });
  await restockModel.finish(site.id, hour, result);
}

/** Sends what this hour still has to send. */
async function tick(now = new Date()) {
  const hour = new Date(now);
  hour.setUTCMinutes(0, 0, 0); // Manila is a whole number of hours from UTC
  const at = hour.toLocaleTimeString('en-GB', { timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit' });
  for (const site of (await restockModel.unsent(hour)).filter((s) => isOpen(at, s))) {
    try {
      await send(site, hour, manilaToday(now));
    } catch (err) {
      console.error(`[restock] site ${site.id}:`, describeError(err));
    }
  }
}

let timer = null;
/** Looks once a minute, and at once, for these messages and the reminders of transfers: a check that takes longer than that is not joined by a second one. */
function start() {
  if (timer || !hasDbConfig()) return;
  let running = false;
  const check = async () => {
    if (running) return;
    running = true;
    try { await tick(); } catch (err) { console.error('[restock] check failed:', describeError(err)); }
    try { await transferReminder.remind(); } catch (err) { console.error('[transfer] check failed:', describeError(err)); }
    running = false;
  };
  timer = setInterval(check, MINUTE);
  void check();
  console.log(`[restock] hourly messages on, push ${pushService.key() ? 'on' : 'off'}`);
}

module.exports = { tick, start, title, isOpen };
