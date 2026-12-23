// Where the app goes after somebody signed in: the page they asked for, and only pages of Invex itself. Run: pnpm test
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('after signing in, only a page of Invex itself is opened', async () => {
  const { pageOf } = await import('../../frontend/src/lib/afterSignIn.ts');
  for (const page of ['/scan/out', '/products/12?tab=lots#photos', '/records?from=2026-01-01']) assert.equal(pageOf(page), page);
  for (const other of [undefined, null, 5, '', 'stock', '/login', '/login?x=1', '//other.example', '/\\other.example', '\\\\other.example',
    '/\t/other.example', '/\n/other.example', 'https://other.example/stock', 'javascript:alert(1)']) assert.equal(pageOf(other), '/', String(other));
});
