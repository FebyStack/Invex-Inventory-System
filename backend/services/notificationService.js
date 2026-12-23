const { query, hasDbConfig } = require('../src/config/db');
const env = require('../src/config/env');
const notificationModel = require('../models/notificationModel');
const restockModel = require('../models/restockModel');
const restockService = require('./restockService');
const realtimeService = require('./realtimeService');
const { manilaToday } = require('./askTime');
const { describeError } = require('../src/utils/describeError');

// ── Email transport (lazy + optional) ─────────────────────────────────
// nodemailer is optional. If the package isn't installed (or SMTP isn't
// configured), the scanner still creates in-app notifications — it just
// skips the email step instead of crashing the server.
let cachedTransport = null;
let transportLoaded = false;

function getTransport() {
  if (transportLoaded) return cachedTransport;
  transportLoaded = true;
  const { smtp } = env;
  if (!smtp || !smtp.host || !smtp.user || !smtp.pass) {
    return null;
  }
  try {
    const nodemailer = require('nodemailer');
    cachedTransport = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: { user: smtp.user, pass: smtp.pass },
    });
    return cachedTransport;
  } catch (err) {
    console.warn('[notifications] nodemailer not installed — skipping email delivery.');
    return null;
  }
}

async function sendEmail({ subject, html, text }) {
  const transport = getTransport();
  if (!transport) return { sent: false, reason: 'no-transport' };

  const admins = await notificationModel.getAdminEmails();
  if (admins.length === 0) return { sent: false, reason: 'no-admins' };

  // One message each, so nobody sees the others' addresses. Name and address go apart: as one text, a comma in a name
  // would make a second address of it.
  const results = await Promise.allSettled(admins.map((a) => transport.sendMail({
    from: env.smtp.from || env.smtp.user,
    to: { name: a.full_name, address: a.email },
    subject,
    text,
    html,
  })));
  const failed = results.filter((r) => r.status === 'rejected').map((r) => r.reason.message);
  for (const message of failed) console.error('[notifications] email send failed:', message);
  if (failed.length === admins.length) return { sent: false, reason: 'send-error', error: failed[0] };
  return { sent: true, recipients: admins.length - failed.length };
}

// ── Scanners ────────────────────────────────────────────────────────────

async function scanLowStock() {
  // Each site on its own: a full shelf at one site does not help the other. Low is what the restock list calls low.
  const { rows } = await query(`
    SELECT p.id, p.sku, invex.fn_product_label(p.name, p.strength) AS name, r.low_level, r.usable, r.state, l.id AS location_id, l.name AS location_name
    FROM invex.fn_restock() r
    JOIN invex.products p ON p.id = r.product_id
    JOIN invex.locations l ON l.id = r.location_id
    WHERE r.state <> 'ordered' -- quiet until the day it is expected
  `);

  return rows.map((r) => {
    const isOut = r.usable === 0;
    const type = isOut ? 'OUT_OF_STOCK' : 'LOW_STOCK';
    return {
      type,
      severity: isOut ? 'critical' : 'warning',
      dedup_key: `${type}:${r.id}:${r.location_id}`,
      location_id: r.location_id,
      title: `${isOut ? 'Out of stock' : 'Low stock'} — ${r.name}`,
      body: isOut
        ? `${r.name} (${r.sku}) is out of stock at ${r.location_name}. Low level is ${r.low_level}.`
        : `${r.name} (${r.sku}) is low at ${r.location_name}. Low level is ${r.low_level}.`, // not how many are left: somebody may have to count them
      link: '/reports#low-stock',
    };
  });
}

async function scanExpiring(daysAhead = 7) {
  // Batches expiring within `daysAhead` days, plus already-expired batches
  // that still hold stock.
  const { rows } = await query(
    `
    SELECT
      pb.id           AS batch_id,
      pb.batch_no,
      pb.expiry_date,
      (pb.expiry_date - (now() AT TIME ZONE 'Asia/Manila')::date)::int AS days_until_expiry,
      invex.fn_product_label(p.name, p.strength) AS product_name,
      l.id            AS location_id,
      l.name          AS location_name
    FROM invex.product_batches pb
    JOIN invex.active_products p  ON pb.product_id = p.id
    JOIN invex.active_locations l ON pb.location_id = l.id
    WHERE pb.is_deleted = FALSE
      AND pb.quantity > 0
      AND pb.expiry_date <= (now() AT TIME ZONE 'Asia/Manila')::date + ($1 || ' days')::interval
    ORDER BY pb.expiry_date ASC
    `,
    [daysAhead]
  );

  return rows.map((r) => {
    const expired = r.days_until_expiry < 0;
    const exp = new Date(r.expiry_date).toLocaleDateString('en-US', {
      month: 'short', day: 'numeric', year: 'numeric',
    });
    const dayLabel =
      expired
        ? `expired ${Math.abs(r.days_until_expiry)} day${Math.abs(r.days_until_expiry) === 1 ? '' : 's'} ago`
        : r.days_until_expiry === 0
          ? 'expires today'
          : `expires in ${r.days_until_expiry} day${r.days_until_expiry === 1 ? '' : 's'}`;
    return {
      type: expired ? 'EXPIRED_BATCH' : 'EXPIRING_BATCH',
      severity: expired || r.days_until_expiry <= 2 ? 'critical' : 'warning',
      dedup_key: `${expired ? 'EXPIRED' : 'EXPIRING'}:batch:${r.batch_id}`,
      title: `${expired ? 'Expired' : 'Expiring'} — ${r.product_name}`,
      body: `Lot ${r.batch_no} at ${r.location_name} ${dayLabel} (${exp}).`,
      location_id: r.location_id,
      link: '/batches',
    };
  });
}

// ── Email composition ───────────────────────────────────────────────────

const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function composeDigest(items) {
  const groupBy = (list, key) => list.reduce((acc, x) => {
    const k = key(x);
    (acc[k] = acc[k] || []).push(x);
    return acc;
  }, {});
  const groups = groupBy(items, (i) => i.type);

  const heading = (label, count) =>
    `<h3 style="font:500 14px/1.4 sans-serif;color:#0a0a0b;margin:18px 0 8px;">${label} <span style="color:#888;font-weight:400;">(${count})</span></h3>`;
  const rowFor = (i) =>
    `<tr><td style="padding:6px 12px 6px 0;font:13px/1.5 sans-serif;color:#0a0a0b;">${escapeHtml(i.title)}</td>` +
    `<td style="padding:6px 0;font:12px/1.5 sans-serif;color:#555;">${escapeHtml(i.body)}</td></tr>`;

  let html = `<div style="font:14px/1.5 sans-serif;color:#0a0a0b;">` +
    `<p>The Invex inventory scanner flagged the following issues:</p>`;
  let text = 'Invex inventory alerts:\n\n';

  const order = ['OUT_OF_STOCK', 'EXPIRED_BATCH', 'LOW_STOCK', 'EXPIRING_BATCH'];
  const labels = {
    OUT_OF_STOCK: 'Out of stock',
    EXPIRED_BATCH: 'Expired batches',
    LOW_STOCK: 'Low stock',
    EXPIRING_BATCH: 'Batches expiring within 7 days',
  };
  for (const t of order) {
    const list = groups[t];
    if (!list || list.length === 0) continue;
    html += heading(labels[t], list.length) + `<table cellpadding="0" cellspacing="0">` +
      list.map(rowFor).join('') + `</table>`;
    text += `${labels[t]} (${list.length}):\n` +
      list.map((i) => `  • ${i.title} — ${i.body}`).join('\n') + '\n\n';
  }
  html += `<p style="color:#888;font-size:12px;margin-top:24px;">Sign in to Invex to review and resolve these alerts.</p></div>`;

  return { html, text };
}

// ── Public API ──────────────────────────────────────────────────────────

async function scan({ silent = false } = {}) {
  const findings = [
    ...(await scanLowStock()),
    ...(await scanExpiring(7)),
  ];

  const newlyCreated = [];
  for (const n of findings) {
    try {
      const { row, created } = await notificationModel.upsertNotification(n);
      if (created) newlyCreated.push(row);
    } catch (err) {
      console.error('[notifications] upsert failed for', n.dedup_key, describeError(err));
    }
  }

  // Between two hourly messages the number in the bell follows what is still to order.
  for (const site of await restockModel.waiting(manilaToday())) {
    await notificationModel.retitle(`RESTOCK:${site.location_id}`, restockService.title(site));
  }

  // Restocked items and used-up batches leave the bell, and alert again if the problem returns.
  const cleared = await notificationModel.resolveMissing(findings.map((n) => n.dedup_key));
  for (const site of new Set(cleared.map((n) => n.location_id))) {
    realtimeService.broadcast({ type: 'notification:read', data: { ids: cleared.filter((n) => n.location_id === site).map((n) => n.id) } }, site);
  }

  // Push new alerts to the connected bells of that site at once instead of waiting for the next poll.
  for (const { id, type, severity, title, body, link, location_id, created_at } of newlyCreated) {
    realtimeService.broadcast(
      { type: 'notification:new', data: [{ id, type, severity, title, body, link, location_id, created_at }] }, location_id);
  }

  let emailResult = { sent: false, reason: 'no-new-notifications' };
  if (newlyCreated.length > 0) {
    const subject =
      newlyCreated.length === 1
        ? `[Invex] ${newlyCreated[0].title}`
        : `[Invex] ${newlyCreated.length} new inventory alerts`;
    const { html, text } = composeDigest(newlyCreated);
    emailResult = await sendEmail({ subject, html, text });
    if (emailResult.sent) {
      await notificationModel.markEmailSent(newlyCreated.map((r) => r.id));
    }
  }

  if (!silent) {
    console.log(
      `[notifications] scan complete — ${findings.length} active issue(s), ` +
      `${newlyCreated.length} new, email: ${emailResult.sent ? 'sent' : emailResult.reason}`
    );
  }
  return { findings, newlyCreated, emailResult };
}

// Scanner states: idle → scanning → scanning with one rerun queued → idle.
// Every stock write asks for a scan. Only one runs at a time; a request that arrives mid-scan gets a single
// follow-up scan (so it sees data committed after the running scan read it) instead of a parallel one.
let scanning = null;
let rerun = null;

function runScan(options) {
  if (!scanning) {
    scanning = scan(options).finally(() => { scanning = null; });
    return scanning;
  }
  if (!rerun) {
    rerun = scanning.catch(() => {}).then(() => {
      rerun = null;
      return runScan(options);
    });
  }
  return rerun;
}

// Fire-and-forget scan after a stock change. A failed scan must never fail (or crash) the request that asked.
function requestScan() {
  runScan({ silent: true }).catch((err) => console.error('[notifications] scan failed:', describeError(err)));
}

let intervalHandle = null;
function start(intervalMs = 15 * 60 * 1000) {
  if (intervalHandle) return;
  if (!hasDbConfig()) {
    console.log('[notifications] scanner disabled (database not configured).');
    return;
  }
  setTimeout(() => {
    runScan().catch((err) => console.error('[notifications] initial scan failed:', err));
  }, 5000);
  intervalHandle = setInterval(() => {
    runScan().catch((err) => console.error('[notifications] periodic scan failed:', err));
  }, intervalMs);
  console.log(`[notifications] scanner started (every ${Math.round(intervalMs / 60000)} min)`);
}

function stop() {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}

module.exports = { runScan, requestScan, start, stop, composeDigest };
