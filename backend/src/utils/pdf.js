const fs = require('node:fs');
const path = require('node:path');
const { buffer } = require('node:stream/consumers');
const PDFDocument = require('pdfkit');
const { printable } = require('./input');

// IBM Plex Sans (SIL Open Font License, backend/assets/fonts/OFL.txt): the fonts every PDF reader has lack the peso sign.
const font = (style) => fs.readFileSync(path.join(__dirname, `../../assets/fonts/IBMPlexSans-${style}.otf`));
const FONTS = { regular: font('Regular'), bold: font('SemiBold') };

/** Draws an A4 document and returns it as a Buffer: `draw(doc)`, with the fonts 'regular' and 'bold'. */
async function makePdf({ title, margin }, draw) {
  const doc = new PDFDocument({ size: 'A4', margin, bufferPages: true, info: { Title: title }, font: null });
  for (const [name, file] of Object.entries(FONTS)) doc.registerFont(name, file);
  const { text } = doc;
  doc.text = (value, ...rest) => text.call(doc, printable(String(value)), ...rest);
  const bytes = buffer(doc);
  draw(doc.font('regular'));
  doc.end();
  return bytes;
}

module.exports = { makePdf };
