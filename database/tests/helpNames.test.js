// Every button and page that the help, the guide and Invex itself name does exist. Run: pnpm test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '../..');
const read = (file) => readFileSync(join(root, file), 'utf8');
const HELP = 'backend/services/askHelpGuide.md';
const GUIDE = 'frontend/src/lib/guide.ts';
const code = ['frontend/src', 'backend/controllers', 'backend/models', 'backend/services'].flatMap((dir) => readdirSync(join(root, dir), { recursive: true })
  .filter((file) => /\.(tsx?|js)$/.test(file)).map((file) => join(dir, file)));

// Every text of the app: whole strings, and what stands between two tags. A number that is filled in is a #.
const strings = (text) => [...text.matchAll(/'((?:[^'\\\n]|\\.)*)'|"([^"\n]*)"|`([^`]*)`|>([^<>{}\n]+)</g)]
  .map((found) => found.slice(1).find((part) => part !== undefined).replace(/\\'/g, "'").replace(/\$\{[^}]*\}/g, '#').trim());
const app = code.filter((file) => file.startsWith('frontend') && file !== GUIDE).map(read).join('\n');
const labels = new Set(strings(app));

test('what the help and the guide quote is on a page', () => {
  // Not ours, an example of a question, or put together from parts.
  const others = ['See 3 items', 'Add to Home Screen', 'what is low on stock?', 'when will Hotdog run out?', 'what should I reorder?'];
  const quoted = [read(HELP), ...strings(read(GUIDE))].flatMap((text) => [...text.matchAll(/"([^"\n]+)"/g)].map(([, name]) => name));
  assert.ok(quoted.length > 30);
  const filled = app.replace(/\$?\{[^{}]*\}/g, '#');
  assert.deepEqual(quoted.filter((name) => !others.includes(name) && !app.includes(name) && !filled.includes(name.replace(/\d+/g, '#'))), []);
});

test('what somebody is told to press, choose or open has that name', () => {
  // Of the phone or the browser.
  const others = ['Share', 'Settings', 'Safari'];
  const wrong = [HELP, ...code].flatMap((file) => [...read(file).matchAll(/\b(?:press|choose|tap|open)(?:e?s)? "?([A-Z][\w-]+(?: (?:[a-z']+|[A-Z]\w*)){0,5})/gi)]
    .filter(([, said]) => /^[A-Z]/.test(said) && !others.includes(said.split(' ')[0]))
    .filter(([, said]) => !said.split(' ').some((_, i, words) => labels.has(words.slice(0, i + 1).join(' '))))
    .map(([, said]) => `${file}: ${said}`));
  assert.deepEqual(wrong, []);
});
