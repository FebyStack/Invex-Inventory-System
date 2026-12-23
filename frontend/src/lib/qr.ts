/** A QR code of `text`, as a picture to show (SVG) and one to save (PNG). Its writer is loaded with the first code. */
export async function qrOf(text: string) {
  const [zxing, { default: wasm }] = await Promise.all([import('zxing-wasm/writer'), import('zxing-wasm/writer/zxing_writer.wasm?url')]);
  // From our own server: by itself zxing-wasm gets this file from a public one.
  zxing.prepareZXingModule({ overrides: { wasmBinary: await (await fetch(wasm)).arrayBuffer() } });
  const { svg, image, error } = await zxing.writeBarcode(text, { format: 'QRCode', ecLevel: 'M', scale: 20 });
  if (error || !image) throw new Error('The QR code could not be made. Try again.');
  return { svg, image };
}
