#!/usr/bin/env node
/**
 * Behaviour snapshot of every endpoint that changes stock inside a transaction (adjustments, stock in and out, transfers,
 * undo, product create). For each call it records the HTTP status, message,
 * stock change at two sites, and how many connections were left inside an open transaction.
 *
 * Use it to prove a refactor changed nothing: run it before and after, then diff the two files.
 * Run it ONLY against a local copy of the database (see "Safe test run" in PROJECT.md); it reads stock with psql.
 *
 *   INVEX_URL=http://localhost:3100 INVEX_DB=invex_smoke INVEX_ADMIN=<admin> INVEX_STAFF=<staff account at a site> \
 *   INVEX_PASS=<password of both> node scripts/stock-behaviour-check.js > before.json
 */
const { execSync } = require('child_process');
const { randomUUID } = require('crypto');
const { photos } = require('../database/tests/photos');
const BASE = process.env.INVEX_URL || 'http://localhost:3100';
const PW = process.env.INVEX_PASS;
const DB = process.env.INVEX_DB;
const ADMIN = process.env.INVEX_ADMIN;
const STAFF = process.env.INVEX_STAFF;
if (!PW || !DB || !ADMIN || !STAFF || !/^\w+$/.test(DB)) {
  console.error('Set INVEX_DB (local test database), INVEX_ADMIN, INVEX_STAFF and INVEX_PASS.');
  process.exit(2);
}
const out = [];

const sql = (q) => execSync(`psql -U postgres -d ${DB} -Atc "set search_path=invex; ${q}"`).toString().trim().split('\n').pop();

async function call(token, method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* not json */ }
  return { status: res.status, json };
}

async function login(username) {
  const r = await call(null, 'POST', '/api/auth/login', { username, password: PW });
  if (!r.json || !r.json.token) throw new Error(`login failed for ${username}: ${r.status}`);
  return r.json.token;
}

(async () => {
  const admin = await login(ADMIN);
  const staff = await login(STAFF);
  const staffLoc = Number(sql(`select location_id from users where username='${STAFF.replace(/[^\w.-]/g, '')}'`));

  // Product with stock at the staff account's site (A) and any other location (B).
  const P = Number(sql(`select product_id from product_stock ps join active_products p on p.id=ps.product_id where location_id=${staffLoc} and quantity>=20 order by product_id limit 1`));
  const A = staffLoc;
  const B = Number(sql(`select id from active_locations where id<>${A} order by id limit 1`));
  const reason = Number(sql("select id from reason_codes where adjustment_type='BOTH' and is_deleted=false order by id limit 1"));

  const stock = () => {
    const a = Number(sql(`select coalesce((select quantity from product_stock where product_id=${P} and location_id=${A}),0)`));
    const b = Number(sql(`select coalesce((select quantity from product_stock where product_id=${P} and location_id=${B}),0)`));
    return [a, b];
  };

  const step = async (name, token, method, path, body) => {
    const before = stock();
    const r = await call(token, method, path, body);
    const after = stock();
    out.push({
      name,
      status: r.status,
      success: r.json && r.json.success,
      code: r.json && r.json.code,
      message: r.json && String(r.json.message || '').replace(/\d+/g, 'N'),
      dA: after[0] - before[0],
      dB: after[1] - before[1],
      openTx: Number(sql(`select count(*) from pg_stat_activity where datname='${DB}' and state like 'idle in transaction%'`)),
    });
    return r.json && r.json.data;
  };

  const adj = (type, qty, extra = {}) => ({ product_id: P, location_id: A, adjustment_type: type, quantity_change: qty, reason_code_id: reason, ...extra });

  // --- adjustments ---
  const a1 = await step('adj INCREASE 3', admin, 'POST', '/api/adjustments', adj('INCREASE', 3, { lot: 'CHECK', expiry_date: '2099-01-31' }));
  const a2 = await step('adj DECREASE 2', admin, 'POST', '/api/adjustments', adj('DECREASE', 2));
  await step('adj TRANSFER (refused)', admin, 'POST', '/api/adjustments', adj('TRANSFER', 1, { to_location_id: B }));
  await step('adj DECREASE too much', admin, 'POST', '/api/adjustments', adj('DECREASE', 99999999));
  await step('adj bad type', admin, 'POST', '/api/adjustments', adj('FOO', 1));
  await step('adj missing fields', admin, 'POST', '/api/adjustments', { product_id: P });
  await step('adj bad reason', admin, 'POST', '/api/adjustments', { ...adj('INCREASE', 1), reason_code_id: 99999999 });
  await step('adj fractional qty', admin, 'POST', '/api/adjustments', adj('INCREASE', 1.5));
  await step('adj staff other location', staff, 'POST', '/api/adjustments', { ...adj('INCREASE', 1), location_id: B });
  await step('adj staff own location (refused)', staff, 'POST', '/api/adjustments', adj('INCREASE', 1));
  await step('adj undo INCREASE', admin, 'POST', `/api/records/correction/${a1 && a1.id}/undo`, {});
  await step('adj undo DECREASE', admin, 'POST', `/api/records/correction/${a2 && a2.id}/undo`, {});
  await step('adj undo missing', admin, 'POST', '/api/records/correction/99999999/undo', {});

  // --- stock in and stock out ---
  const move = async (name, token, kind, location_id, data) => {
    const before = stock();
    const made_at = new Date().toISOString();
    const r = await call(token, 'POST', '/api/sync', { device_time: made_at, records: [{ id: randomUUID(), kind, location_id, made_at, live: true, data }] });
    const [result] = (r.json && r.json.results) || [];
    const after = stock();
    out.push({ name, status: r.status, result: result && result.status, code: result && result.code, dA: after[0] - before[0], dB: after[1] - before[1] });
    return result && result.record && result.record.id;
  };
  const item = (quantity) => [{ product_id: P, quantity, expiry: '2099-01-31' }];
  const o1 = await move('stock in 4', admin, 'stock_in', A, { items: item(4) });
  const o2 = await move('stock out 2', admin, 'stock_out', A, { reason: 'used', items: item(2) });
  await move('stock out too much', admin, 'stock_out', A, { reason: 'used', items: item(99999) });
  await move('stock out no items', admin, 'stock_out', A, { reason: 'used', items: [] });
  await move('unknown kind', admin, 'foo', A, { items: item(1) });
  await move('stock in no site', admin, 'stock_in', undefined, { items: item(1) });
  await move('stock in staff other location', staff, 'stock_in', B, { items: item(1) });
  await move('stock in staff own location', staff, 'stock_in', A, { items: item(1) });
  await step('stock in undo', admin, 'POST', `/api/records/stock_in/${o1}/undo`, {});
  await step('stock out undo', admin, 'POST', `/api/records/stock_out/${o2}/undo`, {});
  await step('stock out undo missing', admin, 'POST', '/api/records/stock_out/99999999/undo', {});

  // --- transfers ---
  const [curA, curB] = stock();
  const sent = await move('transfer send 1', admin, 'transfer_send', A, { to_location_id: B, items: item(1) });
  await move('transfer send too much', admin, 'transfer_send', A, { to_location_id: B, items: item(99999) });
  await move('transfer send same site', admin, 'transfer_send', A, { to_location_id: A, items: item(1) });
  await move('transfer send bad lot', admin, 'transfer_send', A, { to_location_id: B, items: [{ product_id: P, quantity: 1, batch_id: 99999999 }] });
  await move('transfer send zero', admin, 'transfer_send', A, { to_location_id: B, items: item(0) });
  await move('transfer send staff other site', staff, 'transfer_send', B, { to_location_id: A, items: item(1) });
  await move('transfer receive same person', admin, 'transfer_receive', B, { transfer_id: sent, items: item(1) });
  await move('transfer receive with a reason', admin, 'transfer_receive', B, { transfer_id: sent, items: item(1), override_reason: 'Check' });
  await move('transfer receive twice', admin, 'transfer_receive', B, { transfer_id: sent, items: item(1), override_reason: 'Check' });
  await step('transfer reverse', admin, 'POST', `/api/transfers/${sent}/reverse`, { reason: 'Check' });
  await step('transfer reverse twice', admin, 'POST', `/api/transfers/${sent}/reverse`, { reason: 'Check' });
  const back = await move('transfer send 1 again', admin, 'transfer_send', A, { to_location_id: B, items: item(1) });
  await step('transfer cancel staff (refused)', staff, 'POST', `/api/transfers/${back}/cancel`, { reason: 'Check' });
  await step('transfer cancel', admin, 'POST', `/api/transfers/${back}/cancel`, { reason: 'Check' });
  await step('transfer confirm back', staff, 'POST', `/api/transfers/${back}/confirm-back`, {});

  // --- products create ---
  const cat = Number(sql('select id from active_categories order by id limit 1'));
  const np = await step('product create', admin, 'POST', '/api/products', { name: `FSM check ${Date.now()}`, location_id: A, category_id: cat, unit_price: 1, initial_quantity: 3, photos: photos() });
  out.push({ name: 'product create seeded stock', qty: np ? Number(sql(`select coalesce(sum(quantity),0) from product_stock where product_id=${np.id}`)) : null, hasSku: !!(np && np.sku) });
  await step('product create bad location', admin, 'POST', '/api/products', { name: 'FSM bad loc', location_id: 99999999, category_id: cat, unit_price: 1, photos: photos() });
  await step('product create missing fields', admin, 'POST', '/api/products', { name: 'x' });
  await step('product create bad category', admin, 'POST', '/api/products', { name: `FSM bad cat ${Date.now()}`, location_id: A, category_id: 99999999, unit_price: 1, photos: photos() });
  await step('product create staff other location', staff, 'POST', '/api/products', { name: 'FSM sub', location_id: B, category_id: cat, unit_price: 1 });
  if (np) await step('product delete', admin, 'DELETE', `/api/products/${np.id}`);

  // --- notifications scan (single-flight must still return the same shape) ---
  const scans = await Promise.all([1, 2, 3].map(() => call(admin, 'POST', '/api/notifications/scan')));
  out.push({ name: 'scan x3 concurrent', statuses: scans.map((s) => s.status), shape: scans.map((s) => Object.keys((s.json && s.json.data) || {}).sort().join(',')) });

  // --- health + leaked transactions ---
  const h = await call(null, 'GET', '/api/health');
  out.push({ name: 'health', status: h.status });
  await new Promise((r) => setTimeout(r, 1500));
  out.push({
    name: 'connections left inside a transaction',
    count: Number(sql(`select count(*) from pg_stat_activity where datname='${DB}' and state like 'idle in transaction%'`)),
  });
  out.push({ name: 'net stock drift', drift: stock().map((v, i) => v - [curA, curB][i]) });

  console.log(JSON.stringify(out, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
