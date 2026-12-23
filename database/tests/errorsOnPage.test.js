// An error that stands on the page is not said again by a pop-up, which covers it or the Save button on a phone.
// Run: pnpm test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SRC } = require('./browser');

test('an error is in view when all of it is inside the window', async () => {
  const { isInView } = await import(`${SRC}lib/inView.ts`);
  const at = (top, height) => isInView({ top, height, bottom: top + height }, 600);
  assert.deepEqual([at(100, 20), at(580, 20)], [true, true]);
  assert.deepEqual([at(-10, 20), at(590, 20), at(900, 20)], [false, false, false]);
  assert.equal(at(0, 0), false, 'on a page that is not drawn');
});

test('a field with a mistake gets the message, the focus and the screen, and no pop-up', async () => {
  const seen = [];
  const field = { id: 'a', tabIndex: 0, closest: () => ({ append: (p) => seen.push(p.textContent) }), setAttribute() {}, getAttribute: () => null, focus: () => seen.push('focus'), scrollIntoView: () => seen.push('scroll') };
  Object.assign(globalThis, { toasts: [], HTMLInputElement: class {}, document: { createElement: () => ({}) } });
  const { fieldError } = await import(`${SRC}lib/formErrors.ts?page=0`);
  fieldError(field, 'Choose a unit from the list.');
  await new Promise((done) => { setTimeout(done, 5); });
  assert.deepEqual([seen, toasts], [['Choose a unit from the list.', 'focus', 'scroll'], []]);
});
