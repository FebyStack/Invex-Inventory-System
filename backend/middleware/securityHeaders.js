// What a browser may do with an answer of this server. It lists all that the app uses, so a script, picture or address that
// somebody else got into a page is not run, shown or asked. Something new in the app may need a word here.
const POLICY = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'", // the barcode reader is WebAssembly
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' blob: data:", // photos of products and of a scan
  "connect-src 'self'", // the API and /ws; only the server talks to Supabase
  "worker-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'", // every form is sent by the app itself
  "frame-ancestors 'none'",
].join('; ');

/** Goes first, so that errors and files carry them too. */
module.exports = (req, res, next) => {
  res.set({
    'Content-Security-Policy': POLICY,
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()',
    'X-Robots-Tag': 'noindex, nofollow',
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
};
