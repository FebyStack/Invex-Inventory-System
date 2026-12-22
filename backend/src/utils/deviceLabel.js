// First match wins: Edge and Opera also say "Chrome", and everything says "Safari".
const BROWSERS = [[/Edg/, 'Edge'], [/OPR/, 'Opera'], [/SamsungBrowser/, 'Samsung Internet'], [/Firefox|FxiOS/, 'Firefox'],
  [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']];
const DEVICES = [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/CrOS/, 'Chromebook'],
  [/Macintosh/, 'Mac'], [/Linux/, 'Linux']];

/** "Safari on iPhone" from a User-Agent header. */
const deviceLabel = (userAgent) => {
  const pick = (list) => list.find(([pattern]) => pattern.test(userAgent || ''))?.[1];
  return [pick(BROWSERS), pick(DEVICES)].filter(Boolean).join(' on ') || 'Unknown device';
};

module.exports = { deviceLabel };
