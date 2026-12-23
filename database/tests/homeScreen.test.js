// Where a waiting list may be kept: not in a browser on an iPhone or iPad, only in the app on its Home Screen. What such
// a browser sends without an answer keeps its id.
// Node strips the types of the app's own file. Run: pnpm test
const { test, before } = require('node:test');
const assert = require('node:assert/strict');

let isApple;
before(async () => { ({ isApple } = await import('../../frontend/src/lib/homeScreen.ts')); });

const device = (userAgent, platform, maxTouchPoints) => ({ userAgent, platform, maxTouchPoints });
const IOS = 'AppleWebKit/605.1.15 (KHTML, like Gecko)';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';

test('every browser on an iPhone or iPad is recognised, also one that says it is a Mac', () => {
  for (const it of [
    device(`Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) ${IOS} Version/18.5 Mobile/15E148 Safari/604.1`, 'iPhone', 5),
    device(`Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) ${IOS} CriOS/142.0.0.0 Mobile/15E148 Safari/604.1`, 'iPhone', 5),
    device(`Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) ${IOS} FxiOS/145.0 Mobile/15E148 Safari/605.1.15`, 'iPhone', 5),
    device(`Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) ${IOS} EdgiOS/141.0 Version/18.0 Mobile/15E148 Safari/604.1`, 'iPad', 5),
    device(`${MAC} ${IOS} Version/26.1 Safari/605.1.15`, 'MacIntel', 5), // an iPad, or "Request Desktop Website"
    device(`${MAC} ${IOS} Version/26.1 Safari/605.1.15`, 'iPhone', 5),
  ]) assert.equal(isApple(it), true, `${it.userAgent} on ${it.platform}`);
});

test('a Mac, a Windows laptop with a touch screen and Android are not', () => {
  for (const it of [
    device(`${MAC} ${IOS} Version/26.1 Safari/605.1.15`, 'MacIntel', 0),
    device('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36', 'Win32', 10),
    device('Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36', 'Linux armv81', 5),
  ]) assert.equal(isApple(it), false, `${it.userAgent} on ${it.platform}`);
});
