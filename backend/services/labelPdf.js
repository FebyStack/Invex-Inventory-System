const fs = require('node:fs');
const { prepareZXingModule, writeBarcode } = require('zxing-wasm/writer');
const { makePdf } = require('../src/utils/pdf');
const { showDate } = require('./records/stock');

// The program that makes the QR codes, from the package itself: by default it is fetched from the internet.
prepareZXingModule({ overrides: { wasmBinary: fs.readFileSync(require.resolve('zxing-wasm/writer/zxing_writer.wasm')) } });

// A sheet of 3 × 8 stickers of 70 × 37 mm, the common A4 size without gaps.
const mm = (n) => (n * 72) / 25.4;
const [ACROSS, DOWN] = [3, 8];
const [WIDTH, HEIGHT, TOP] = [mm(70), mm(37), mm(0.5)];
const PAD = mm(4); // printers leave the edge of the page empty, and no sheet lies exactly right
const QR = mm(21); // 21 squares of 1 mm, with 4 mm of nothing around it, as scanners want
const TEXT = { x: PAD + QR + mm(4), width: WIDTH - PAD * 2 - QR - mm(4) };

/** Draws a QR code of `size` points: one rectangle for each run of dark squares. */
async function readQr(code) {
  const { symbol, error } = await writeBarcode(code, { format: 'QRCode', ecLevel: 'M' });
  if (error) throw new Error(error);
  const { data, width } = symbol;
  const runs = [];
  for (let i = 0; i < data.length; i += 1) {
    if (data[i]) continue; // light
    const last = runs.at(-1);
    if (last && last.y === Math.floor(i / width) && last.x + last.length === i % width) last.length += 1;
    else runs.push({ x: i % width, y: Math.floor(i / width), length: 1 });
  }
  return { runs, width };
}

/** Writes `text` in a box: smaller until it fits, and cut off with … when even the smallest size does not. */
function fit(doc, text, x, y, { width, height, size, least, font = 'regular' }) {
  doc.font(font);
  let now = size;
  // A word wider than the box would be broken in two before the height is used up.
  const fits = () => doc.fontSize(now).heightOfString(text, { width }) <= height && text.split(/\s+/).every((word) => doc.widthOfString(word) <= width);
  while (now > least && !fits()) now -= 0.5;
  doc.fontSize(now).text(text, x, y, { width, height: height + 0.1, ellipsis: true });
}

/** The stickers of these labels (labelModel.forPrint) as a PDF. */
async function labelPdf(labels) {
  const codes = await Promise.all(labels.map((label) => readQr(label.code)));
  return makePdf({ title: 'Labels', margin: 0 }, (doc) => labels.forEach((label, i) => {
    const place = i % (ACROSS * DOWN);
    if (i && !place) doc.addPage();
    const left = (place % ACROSS) * WIDTH;
    const top = TOP + Math.floor(place / ACROSS) * HEIGHT;

    const { runs, width } = codes[i];
    const dot = QR / width;
    for (const { x, y, length } of runs) doc.rect(left + PAD + x * dot, top + PAD + y * dot, length * dot, dot);
    doc.fill('black');

    const line = (text, y, box) => text && fit(doc, text, left + TEXT.x, top + PAD + mm(y), { width: TEXT.width, least: 5, ...box });
    line(label.name, 0, { height: mm(9.6), size: 10, font: 'bold' });
    line(label.strength, 9.8, { height: mm(3.6), size: 8 });
    line(`${label.pieces} piece${label.pieces === 1 ? '' : 's'}`, 13.3, { height: mm(3.6), size: 8, font: 'bold' });
    line(label.lot && `Lot ${label.lot}`, 16.9, { height: mm(3.2), size: 7 });
    line(label.expiry && `Expires ${showDate(label.expiry)}`, 20, { height: mm(3.2), size: 7 });
    fit(doc, label.code, left + PAD, top + PAD + QR + mm(3.8), { width: WIDTH - PAD * 2, height: mm(4), size: 8, least: 6 });
  }));
}

module.exports = { labelPdf };
