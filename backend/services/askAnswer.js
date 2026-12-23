// Ask Invex answer sentences, written by the server from the rows, so every number stays with its product.
// Pure: no I/O. Rows are sorted here; query order is never relied on.
const { span } = require('./askText');

const int = (v) => Math.round(Number(v));
const byText = (a, b) => String(a ?? '').localeCompare(String(b ?? ''));
const date = (v) => new Date(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
// A calendar date (YYYY-MM-DD) read as itself, whatever the server's time zone.
const day = (v) => new Date(`${String(v).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const rate = (v) => Math.round(Number(v) * 10) / 10;

// As on the restock list: expired pieces are there, but nobody can use them.
const usable = (row) => int(row.on_hand) - int(row.expired ?? 0);
const notCounted = (rows, ceb) => {
  const x = rows.reduce((sum, row) => sum + int(row.expired ?? 0), 0);
  return !x ? '' : ceb ? ` Wala maapil ang ${x} nga expired na.` : ` ${x} expired ${x === 1 ? 'piece is' : 'pieces are'} not counted.`;
};

const SENTENCES = {
  stock_of_product: ({ rows, ceb, m }) => {
    const p = rows[0].product_name;
    const expired = notCounted(rows, ceb);
    if (rows.length === 1) {
      const [{ location_name: loc }] = rows;
      const q = usable(rows[0]);
      const r = int(rows[0].low_level);
      if (q === 0) return (ceb ? `Wala nay ${p} sa ${loc}. Order na bay.` : `${p} is out of stock at ${loc}. Order na bay.`) + expired;
      if (q <= r) {
        return (ceb ? `Naa pay ${q} ka ${p} sa ${loc}, ubos na sa low level nga ${r}. Order na bay.`
          : `There are ${q} ${p} left at ${loc}, below the low level of ${r}. Order na bay.`) + expired;
      }
      return (ceb ? `Naa pay ${q} ka ${p} sa ${loc}. Okay pa, low level kay ${r}.`
        : `There are ${q} ${p} at ${loc}. Still fine, the low level is ${r}.`) + expired;
    }
    const total = rows.reduce((sum, row) => sum + usable(row), 0);
    const [most] = [...rows].sort((a, b) => usable(b) - usable(a) || byText(a.location_name, b.location_name));
    const q = usable(most);
    return (ceb ? `Naa pay ${total} ka ${p} sa ${m} ka site. Pinakadaghan sa ${most.location_name}, ${q}.`
      : `There are ${total} ${p} across ${m} sites. Most at ${most.location_name}, with ${q}.`) + expired;
  },

  low_stock: ({ rows, ceb, m, lead, at }) => {
    const sorted = [...rows].sort((a, b) => int(a.current_stock) - int(b.current_stock)
      || byText(a.product_name, b.product_name) || byText(a.location_name, b.location_name));
    const n = sorted.length;
    const q = int(sorted[0].current_stock);
    const names = sorted.filter((r) => int(r.current_stock) === q).slice(0, 2)
      .map((r) => `${r.product_name}${at(r)}`).join(ceb ? ' ug ' : ' and ');
    if (ceb) {
      const where = m > 1 ? ` sa ${m} ka site` : lead;
      return `${n === 1 ? 'Usa' : n} ka produkto ubos na sa low level${where}. `
        + `Pinakaubos ang ${names}, ${q === 0 ? 'wala nay nabilin.' : `${q} nalang.`} Order na bay.`;
    }
    const where = m > 1 ? ` across ${m} sites` : lead;
    return `${n === 1 ? '1 product is' : `${n} products are`} below low level${where}. `
      + `Lowest: ${names}, ${q === 0 ? 'with none left.' : `with ${q} left.`} Order na bay.`;
  },

  expiring_batches: ({ args, rows, ceb, lead, w }) => {
    const sorted = [...rows].sort((a, b) => int(a.days_until_expiry) - int(b.days_until_expiry));
    // One batch always names its own location.
    const own = (r) => (r.location_name ? (ceb ? ` sa ${r.location_name}` : ` at ${r.location_name}`) : '');
    const k = new Set(sorted.map((r) => r.product_name)).size;
    const of = ceb ? ` (${k === 1 ? 'usa' : k} ka produkto)` : ` (${k} ${k === 1 ? 'product' : 'products'})`;
    if (args.status === 'expired') {
      // Expired batches always hold stock; the most recent expiry leads.
      const last = sorted[sorted.length - 1];
      const { product_name: p, batch_no: b } = last;
      const d = -int(last.days_until_expiry);
      const q = int(last.quantity);
      if (sorted.length === 1) {
        return ceb ? `Usa ka batch ang na-expire na: ${q} ka ${p}, batch ${b}${own(last)}, ${d} ka adlaw ang nilabay.`
          : `One batch has expired: ${q} ${p}, batch ${b}${own(last)}, ${d} days ago.`;
      }
      return ceb ? `${sorted.length} ka batch${of} ang na-expire na ug naa pay stock${lead}. Pinakabag-o ang ${p}, batch ${b}, na-expire ${d} ka adlaw ang nilabay, ${q} pa ang nabilin.`
        : `${sorted.length} batches${of} have expired and still hold stock${lead}. Most recent: ${p}, batch ${b}, expired ${d} days ago, ${q} left.`;
    }
    const [first] = sorted;
    const d = int(first.days_until_expiry);
    let phrase;
    if (d === 0) phrase = ceb ? 'ma-expire karon' : 'expires today';
    else phrase = ceb ? `ma-expire sulod sa ${d} ka adlaw` : `expires in ${d} days`;
    const p = first.product_name;
    const b = first.batch_no;
    if (sorted.length === 1) {
      const qty = int(first.quantity);
      // A batch whose recorded quantity is 0 is named without a count.
      const what = qty > 0 ? (ceb ? `${qty} ka ${p}` : `${qty} ${p}`) : p;
      return ceb ? `Usa ka batch ang ${phrase}: ${what}, batch ${b}${own(first)}.` : `One batch ${phrase}: ${what}, batch ${b}${own(first)}.`;
    }
    // "How many products expire?": say the batches and the different products they belong to.
    return ceb ? `${sorted.length} ka batch${of} ang ma-expire ${w('ahead')}${lead}. Pinakauna ang ${p}, batch ${b}, ${phrase}.`
      : `${sorted.length} batches${of} expire ${w('ahead')}${lead}. First: ${p}, batch ${b}, ${phrase}.`;
  },

  product_movements: ({ rows, ceb, lead, w }) => {
    const [latest] = [...rows].sort((a, b) => new Date(b.movement_date) - new Date(a.movement_date));
    const n = rows.length;
    const p = latest.product_name;
    const qty = latest.quantity_change == null ? '' : ` ${int(latest.quantity_change) > 0 ? '+' : ''}${int(latest.quantity_change)}`;
    const when = date(latest.movement_date);
    return ceb ? `${n === 1 ? 'Usa' : n} ka lihok sa stock sa ${p} ${w()}${lead}. Ulahi: ${latest.source_type}${qty} sa ${when}.`
      : `${n === 1 ? '1 stock movement' : `${n} stock movements`} for ${p} ${w()}${lead}. Latest: ${latest.source_type}${qty} on ${when}.`;
  },

  orders: ({ args, rows, ceb, lead, w }) => {
    const [latest] = [...rows].sort((a, b) => new Date(b.order_date) - new Date(a.order_date));
    const n = rows.length;
    const word = args.type === 'TRANSFER' ? 'transfer' : 'order';
    const items = int(latest.item_count);
    const when = date(latest.order_date);
    // reference_no is nullable: an order without one is named by its date alone.
    const ref = latest.reference_no ? `${latest.reference_no}${ceb ? ' sa ' : ' on '}` : '';
    return ceb ? `${n === 1 ? 'Usa' : n} ka ${word} ${w()}${lead}. Ulahi: ${ref}${when}, ${items} ka item.`
      : `${n === 1 ? `1 ${word}` : `${n} ${word}s`} ${w()}${lead}. Latest: ${ref}${when}, ${items === 1 ? '1 item' : `${items} items`}.`;
  },

  top_movers: ({ args, rows, ceb, at, w, window }) => {
    const fast = args.direction === 'fast';
    const [one, two] = [...rows].sort((a, b) => (fast ? int(b.units_out) - int(a.units_out) : int(a.units_out) - int(b.units_out))
      || byText(a.product_name, b.product_name));
    const u1 = int(one.units_out);
    // Movers are always counted back from today; when the question named another window, say so.
    const note = window.counted ? (ceb ? ' Giihap pabalik gikan karon.' : ' Counted back from today.') : '';
    if (fast) {
      const next = two ? (ceb ? ` Sunod ang ${two.product_name}${at(two)}, ${int(two.units_out)}.` : ` Next: ${two.product_name}${at(two)}, ${int(two.units_out)}.`) : '';
      return ceb ? `Pinakakusog mahalin ang ${one.product_name}${at(one)}: ${u1} ka nahalin ${w()}.${next}${note}`
        : `Fastest seller: ${one.product_name}${at(one)}, ${u1} sold ${w()}.${next}${note}`;
    }
    if (ceb) {
      return `Pinakahinay mahalin ang ${one.product_name}${at(one)}: ${u1 === 0 ? 'wala gyud nahalin' : `${u1} ra ka nahalin`} ${w()}.${note}`;
    }
    return `Slowest seller: ${one.product_name}${at(one)}, ${u1 === 0 ? 'none' : u1} sold ${w()}.${note}`;
  },

  run_out: ({ args, rows, ceb, lead, m }) => {
    const h = args.horizon;
    // Soonest first; no run-out date (no recent use) last.
    const sorted = [...rows].sort((a, b) => (a.days_left ?? Infinity) - (b.days_left ?? Infinity)
      || byText(a.product_name, b.product_name) || byText(a.location_name, b.location_name));
    const [first] = sorted;
    const p = first.product_name;
    const own = (r) => (r.location_name ? (ceb ? ` sa ${r.location_name}` : ` at ${r.location_name}`) : '');
    const when = (r) => {
      const d = int(r.days_left);
      if (d === 0) return ceb ? 'karon' : 'today';
      return ceb ? `sulod sa ${d} ka adlaw (${day(r.runs_out_on)})` : `in ${d} days (${day(r.runs_out_on)})`;
    };
    const reorder = (n, what = '') => (ceb ? `Order og ${n}${what && ` ka ${what}`} para sa ${h} ka adlaw.` : `Reorder ${n}${what && ` ${what}`} to cover ${h} days.`);
    if (!args.product) {
      const n = sorted.length;
      const where = m > 1 ? (ceb ? ` sa ${m} ka site` : ` across ${m} sites`) : lead;
      const sr = int(first.suggested_reorder);
      return ceb ? `${n === 1 ? 'Usa' : n} ka produkto ang mahurot sulod sa ${h} ka adlaw${where}. Pinakauna ang ${p}${lead ? '' : own(first)}, ${when(first)}. ${reorder(sr, p)}`
        : `${n === 1 ? '1 product runs' : `${n} products run`} out within ${h} days${where}. First: ${p}${lead ? '' : own(first)}, ${when(first)}. ${reorder(sr, p)}`;
    }
    if (first.days_left == null) {
      const where = sorted.length === 1 ? own(first) : lead;
      return ceb ? `Wala pay igong paggamit sa ${p}${where} para masabot kanus-a mahurot.`
        : `${p} has no recent use to forecast from${where}, so there is no run-out date.`;
    }
    if (sorted.length === 1) {
      const q = usable(first);
      const u = rate(first.avg_daily_usage);
      const sr = int(first.suggested_reorder);
      const rest = sr > 0 ? reorder(sr) : (ceb ? `Igo pa para sa ${h} ka adlaw.` : `Enough for the next ${h} days.`);
      return (ceb ? `Mahurot ang ${p}${own(first)} ${when(first)}: ${q} pa ang nabilin, mga ${u} ang magamit kada adlaw. ${rest}`
        : `${p}${own(first)} runs out ${when(first)}: ${q} on hand, about ${u} used a day. ${rest}`) + notCounted(rows, ceb);
    }
    // Only locations that need a reorder are counted; the soonest always needs one when any does.
    const short = sorted.filter((r) => int(r.suggested_reorder ?? 0) > 0);
    const total = short.reduce((sum, r) => sum + int(r.suggested_reorder), 0);
    const n = short.length;
    if (ceb) {
      const order = n === 1 ? `Order og ${total} didto para sa ${h} ka adlaw.` : `Order og ${total} sa ${n} ka site para sa ${h} ka adlaw.`;
      return `Pinakauna mahurot ang ${p}${own(first)}, ${when(first)}. ${n > 0 ? order : `Igo pa sa tanang site para sa ${h} ka adlaw.`}${notCounted(rows, ceb)}`;
    }
    const order = n === 1 ? `Reorder ${total} there to cover ${h} days.` : `Reorder ${total} across ${n} sites to cover ${h} days.`;
    return `${p} runs out first${own(first)}, ${when(first)}. ${n > 0 ? order : `Enough at every site for the next ${h} days.`}${notCounted(rows, ceb)}`;
  },
};

/**
 * compose({ tool, args, rows, lang, locationName, window }) → the answer sentence. locationName: the one queried location, or null.
 * window: the time window read (askText.span), default the days argument.
 */
const compose = ({ tool, args, rows, lang, locationName, window = { days: args.days } }) => {
  const ceb = lang === 'ceb';
  const place = (loc) => (loc ? `${ceb ? ' sa ' : ' at '}${loc}` : '');
  const m = new Set(rows.map((r) => r.location_name)).size;
  return SENTENCES[tool]({
    args, rows, ceb, m, window,
    w: (style) => span(lang, window, style),
    lead: place(locationName),
    at: (row) => (m > 1 ? place(row.location_name) : ''),
  });
};

module.exports = { compose };
