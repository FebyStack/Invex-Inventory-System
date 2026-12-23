const { makePdf } = require('../src/utils/pdf');
const { showDate } = require('./records/stock');

const MARGIN = 40;
const GAP = 8; // between two columns
const COLUMNS = [
  { label: 'Product', width: 190, text: (r) => [r.product.name, r.product.strength].filter(Boolean).join(' ') },
  { label: 'Code', width: 90, text: (r) => r.product.sku },
  { label: 'On hand', width: 75, align: 'right', text: (r) => (r.on_hand === null ? 'Count first' : r.expired ? `${r.on_hand} (${r.expired} expired)` : String(r.on_hand)) },
  { label: 'Order', width: 50, align: 'right', text: (r) => (r.amount === null ? '' : String(r.amount)) },
  { label: 'State', width: 110, text: (r) => (r.state === 'to_order' ? 'To order' : `${r.state === 'late' ? 'Late' : 'Ordered'}, expected ${showDate(r.expected_date)}${r.received ? `, ${r.received} of ${r.ordered} arrived` : ''}`) },
];

/** The restock list (restockModel.list) on paper: one part for each site, its name and the columns again on every page. */
const restockPdf = (rows, now) => makePdf({ title: 'Restock list', margin: MARGIN }, (doc) => {
  const right = doc.page.width - MARGIN;
  const bottom = doc.page.height - MARGIN - 20; // the page number goes under it
  let y = MARGIN;

  const heightOf = (texts) => Math.max(...COLUMNS.map(({ width }, i) => doc.heightOfString(texts[i], { width: width - GAP })));
  const write = (texts) => {
    let x = MARGIN;
    COLUMNS.forEach(({ width, align }, i) => { doc.text(texts[i], x, y, { width: width - GAP, align }); x += width; });
    y += heightOf(texts) + 4;
    doc.moveTo(MARGIN, y).lineTo(right, y).lineWidth(0.5).strokeColor('#cccccc').stroke();
    y += 4;
  };
  const start = (site) => {
    doc.font('bold').fontSize(12).text(site, MARGIN, y, { width: right - MARGIN });
    y = doc.y + 6;
    doc.fontSize(9);
    write(COLUMNS.map((c) => c.label));
    doc.font('regular');
  };

  doc.font('bold').fontSize(18).text('Restock list', MARGIN, y);
  doc.font('regular').fontSize(9).text(`Printed ${now.toLocaleString('en-GB', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' })}`);
  y = doc.y + 14;
  if (!rows.length) doc.fontSize(11).text('Nothing to order.', MARGIN, y);

  let site;
  for (const row of rows) {
    const texts = COLUMNS.map((c) => c.text(row));
    const first = row.location_id !== site;
    doc.font('regular').fontSize(9);
    if (y + heightOf(texts) + (first ? 60 : 0) > bottom) { // a site's name never stands alone at the end of a page
      doc.addPage();
      y = MARGIN;
      start(first ? row.location_name : `${row.location_name} (continued)`);
    } else if (first) {
      if (site) y += 14;
      start(row.location_name);
    }
    site = row.location_id;
    write(texts);
  }

  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i += 1) {
    doc.switchToPage(i);
    doc.font('regular').fontSize(8).text(`Page ${i + 1} of ${count}`, MARGIN, bottom + 8, { width: right - MARGIN, align: 'right', lineBreak: false });
  }
});

module.exports = { restockPdf };
