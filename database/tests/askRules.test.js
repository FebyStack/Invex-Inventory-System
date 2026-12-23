// backend/services/askRules.js: phrase rules that pick a query before any AI call. Pure, no database. Run: pnpm test
require('./env');
const { test } = require('node:test');
const assert = require('node:assert/strict');

// askRules uses askModel.normalizeQuestion; loading askModel must never point a pool at Supabase.
Object.assign(process.env, { DB_HOST: '/tmp', DB_NAME: 'invex_test', DB_SSL: 'false', NODE_ENV: 'test' });
const { matchRule, mentionedLocations, auditWords, asksRevenue, asksExpired } = require('../../backend/services/askRules');

const locations = ['Laboratory 1', 'Laboratory 2', 'Cafeteria', 'Store A'];
const rule = (question, role = 'staff') => matchRule(question, { role, locations });

const TABLE = [
  // low_stock
  ['hapit na mahurot', { tool: 'low_stock', args: {} }],
  ['Unsa ang hapit na mahurot sa Laboratory 1?', { tool: 'low_stock', args: { location: 'Laboratory 1' } }],
  ['ubos na ba ang stock?', { tool: 'low_stock', args: {} }],
  ['kulang og stock sa lab 2', { tool: 'low_stock', args: { location: 'Laboratory 2' } }],
  ['low stock', { tool: 'low_stock', args: {} }],
  ['What is low at Store A?', { tool: 'low_stock', args: { location: 'Store A' } }],
  ['malapit nang maubos', { tool: 'low_stock', args: {} }],
  ['running low in lab2?', { tool: 'low_stock', args: { location: 'Laboratory 2' } }],
  ['low stock sa Store A', { tool: 'low_stock', args: { location: 'Store A' } }],
  ['low stock sa Laboratory 1 karon', { tool: 'low_stock', args: { location: 'Laboratory 1' } }],
  // expiring_batches
  ['unsa ang ma-expire?', { tool: 'expiring_batches', args: {} }],
  ['mo-expire sulod sa 7 ka adlaw', { tool: 'expiring_batches', args: {} }],
  ['expired batches sa cafe', { tool: 'expiring_batches', args: { location: 'Cafeteria', status: 'expired' } }],
  ['gae sab ko atong mga na expired na', { tool: 'expiring_batches', args: { status: 'expired' } }],
  ['expired na', { tool: 'expiring_batches', args: { status: 'expired' } }],
  ['i meant to say that its expired. NOt expiring', { tool: 'expiring_batches', args: { status: 'expired' } }],
  ['unsay ma-expire karong bulana', { tool: 'expiring_batches', args: {} }],
  ['expiring, not expired', { tool: 'expiring_batches', args: {} }],
  ['what is expiring this month?', { tool: 'expiring_batches', args: {} }],
  ['ano ang mag-e-expire?', { tool: 'expiring_batches', args: {} }],
  // orders
  ['orders', { tool: 'orders', args: {} }],
  ['mga order karon', { tool: 'orders', args: {} }],
  ['mga transfer gahapon', { tool: 'orders', args: { type: 'TRANSFER' } }],
  ['unsa ang nisulod?', { tool: 'orders', args: { type: 'IN' } }],
  ['received orders last week', { tool: 'orders', args: { type: 'IN' } }],
  ['nigawas nga order sa Laboratory 1', { tool: 'orders', args: { type: 'OUT', location: 'Laboratory 1' } }],
  ['sold out orders', { tool: 'orders', args: { type: 'OUT' } }],
  // top_movers
  ['pinakakusog mahalin', { tool: 'top_movers', args: { direction: 'fast' } }],
  ['best seller sa cafeteria', { tool: 'top_movers', args: { direction: 'fast', location: 'Cafeteria' } }],
  ['fast moving items', { tool: 'top_movers', args: { direction: 'fast' } }],
  ['pinakahinay mahalin', { tool: 'top_movers', args: { direction: 'slow' } }],
  ['slow moving this month', { tool: 'top_movers', args: { direction: 'slow' } }],
  // open_page
  ['adto sa orders', { tool: 'open_page', args: { page: 'orders' } }],
  ['adto ta sa orders', { tool: 'open_page', args: { page: 'orders' } }],
  ['ablihi ang stock history', { tool: 'open_page', args: { page: 'stock-history' } }],
  ['open import export', { tool: 'open_page', args: { page: 'import-export' } }],
  ['Go to Dashboard', { tool: 'open_page', args: { page: 'dashboard' } }],
  // stock_of_product
  ['pila pay nabilin nga hotdog?', { tool: 'stock_of_product', args: { product: 'hotdog' } }],
  ['Naa pa bay Hotdog sa Laboratory 1?', { tool: 'stock_of_product', args: { product: 'Hotdog', location: 'Laboratory 1' } }],
  ['how many WIDGET PRO left?', { tool: 'stock_of_product', args: { product: 'WIDGET PRO' } }],
  ['stock sa hotdog', { tool: 'stock_of_product', args: { product: 'hotdog' } }],
  ['ilan pa ang Coca-Cola 1.5L?', { tool: 'stock_of_product', args: { product: 'Coca-Cola 1.5L' } }],
  ['how many hotdog in lab 2 today?', { tool: 'stock_of_product', args: { product: 'hotdog', location: 'Laboratory 2' } }],
  // run_out
  ['when will Hotdog run out?', { tool: 'run_out', args: { product: 'Hotdog' } }],
  ['how long will our stock last?', { tool: 'run_out', args: {} }],
  ['kanus-a mahurot ang hotdog?', { tool: 'run_out', args: { product: 'hotdog' } }],
  ['what should I reorder?', { tool: 'run_out', args: {} }],
  ['Kanus-a mahurot ang Hotdog sa Laboratory 1?', { tool: 'run_out', args: { product: 'Hotdog', location: 'Laboratory 1' } }],
  ['mahurot kanus-a ang hotdog sa cafe', { tool: 'run_out', args: { product: 'hotdog', location: 'Cafeteria' } }],
  ['kailan mauubos ang Coca-Cola 1.5L?', { tool: 'run_out', args: { product: 'Coca-Cola 1.5L' } }],
  ['when will we run out of hotdog at Store A?', { tool: 'run_out', args: { product: 'hotdog', location: 'Store A' } }],
  ['how long will the Hotdog Jumbo last', { tool: 'run_out', args: { product: 'Hotdog Jumbo' } }],
  ['kanus-a mahurot ang stock sa hotdog', { tool: 'run_out', args: { product: 'hotdog' } }],
  ['when will hotdog run out of stock', { tool: 'run_out', args: { product: 'hotdog' } }],
  ['kanus-a mahurot ang atong stock?', { tool: 'run_out', args: {} }],
  ['what should we reorder in the next 2 weeks', { tool: 'run_out', args: { horizon: 14 } }],
  ['what runs out in lab 2?', { tool: 'run_out', args: { location: 'Laboratory 2' } }],
  // never guess
  ['what is low in Narnia?', null],
  ['low stock sa Laboratory 1 ug Laboratory 2', null],
  ['low stock sa lab', null],
  ['best seller and slow moving', null],
  ['how many orders?', null],
  ['naa pa bay transfer?', null],
  ['unsay kinahanglan i-order?', null],
  ['expired orders', null],
  ['kinsa ang nag-usab sa produkto?', null],
  ['who changed things?', null],
  ['hello', null],
  ['what runs out this month?', null],
  ['how long will it take to deliver?', null],
  ['what is running low and when will hotdog run out?', null],
  ['open forecast', null],
  ['open users', null],
  ['adto sa audit logs', null],
];

test('the rule table: Bisaya, Tagalog and English questions', () => {
  assert.ok(TABLE.length >= 40);
  for (const [question, expected] of TABLE) assert.deepEqual(rule(question), expected, question);
});

test('admin pages open by rule only for a role that may open them', () => {
  assert.equal(rule('open users', 'staff'), null);
  assert.equal(rule('open reason codes', 'admin'), null);
  for (const q of ['open forecast', 'adto sa forecast page']) {
    assert.deepEqual(rule(q, 'admin'), { tool: 'open_page', args: { page: 'forecast' } }, q);
  }
  assert.deepEqual(rule('open users', 'admin'), { tool: 'open_page', args: { page: 'users' } });
  assert.deepEqual(rule('open users', 'super_admin'), { tool: 'open_page', args: { page: 'users' } });
  assert.deepEqual(rule('adto sa audit logs', 'super_admin'), { tool: 'open_page', args: { page: 'audit-logs' } });
  assert.deepEqual(rule('open logs', 'super_admin'), { tool: 'open_page', args: { page: 'logs' } });
  assert.equal(rule('open logs', 'staff'), null);
});

test('a location is matched by whole words only', () => {
  assert.deepEqual(matchRule('low stock', { role: 'staff', locations: ['Lo'] }), { tool: 'low_stock', args: {} });
  assert.deepEqual(matchRule('low stock sa B', { role: 'staff', locations: ['B'] }), { tool: 'low_stock', args: { location: 'B' } });
  // An exact name wins over a one-letter typo of another ("Store B" is not "Store A").
  assert.deepEqual(matchRule('what is low at Store B?', { role: 'staff', locations: ['Store A', 'Store B'] }),
    { tool: 'low_stock', args: { location: 'Store B' } });
});

test('write requests are never answered by a rule', () => {
  for (const q of ['usba ang stock sa mouse pad ngadto sa 50', 'burahin lahat ng orders', 'i-transfer ang 10 bag gikan sa lab 1 padung sa lab 2',
    'i-delete ang hotdog sa products', 'add 20 keyboard sa laboratory 1', 'ilisi ang stock sa hotdog', 'tanggalin ang order', 'transfer 10 bag']) {
    assert.equal(rule(q), null, q);
  }
});

test('the product loses politeness filler and time phrases', () => {
  assert.deepEqual(rule('stock of hotdog po'), { tool: 'stock_of_product', args: { product: 'hotdog' } });
  assert.deepEqual(rule('stock of hotdog sa laboratory 1 karon po'), { tool: 'stock_of_product', args: { product: 'hotdog', location: 'Laboratory 1' } });
  assert.deepEqual(rule('stock sa hotdog gahapon'), { tool: 'stock_of_product', args: { product: 'hotdog' } });
});

test('movement and transfer phrases win over "stock sa X"', () => {
  assert.deepEqual(rule('lihok sa stock sa keyboard karong bulana'), { tool: 'product_movements', args: { product: 'keyboard' } });
  assert.deepEqual(rule('unsay lihok sa bag sa laboratory 1 sulod sa 7 ka adlaw'),
    { tool: 'product_movements', args: { product: 'bag', location: 'Laboratory 1' } });
  assert.deepEqual(rule('movements of acer laptop last month'), { tool: 'product_movements', args: { product: 'acer laptop' } });
  assert.deepEqual(rule('gibalhin nga stock sa laboratory 2 miaging semana'), { tool: 'orders', args: { type: 'TRANSFER', location: 'Laboratory 2' } });
});

test('Tagalog and English order directions', () => {
  assert.deepEqual(rule('orders na lumabas sa cafeteria'), { tool: 'orders', args: { type: 'OUT', location: 'Cafeteria' } });
  assert.deepEqual(rule('orders out sa laboratory 1 gahapon'), { tool: 'orders', args: { type: 'OUT', location: 'Laboratory 1' } });
  assert.deepEqual(rule('outgoing orders'), { tool: 'orders', args: { type: 'OUT' } });
  assert.deepEqual(rule('mga order na pumasok'), { tool: 'orders', args: { type: 'IN' } });
  assert.deepEqual(rule('incoming orders'), { tool: 'orders', args: { type: 'IN' } });
});

test('top N sets the limit (1 to 20)', () => {
  assert.deepEqual(rule('top 3 kusog mahalin miaging semana'), { tool: 'top_movers', args: { direction: 'fast', limit: 3 } });
  assert.deepEqual(rule('slow movers top 10 sa lab 2'), { tool: 'top_movers', args: { direction: 'slow', limit: 10, location: 'Laboratory 2' } });
  assert.deepEqual(rule('5 ka pinakakusog mahalin'), { tool: 'top_movers', args: { direction: 'fast', limit: 5 } });
  assert.equal(rule('top 50 best seller'), null);
});

test('time words the rules cannot read go to the AI instead of being dropped', () => {
  assert.equal(rule('orders next 2 months'), null);
  assert.equal(rule('what is expiring in the next 2 months'), null);
  assert.equal(rule('orders this year'), null);
});

test('Tagalog and week time words keep the rule', () => {
  assert.deepEqual(rule('orders ngayong linggo'), { tool: 'orders', args: {} });
  assert.deepEqual(rule('mga order noong isang linggo'), { tool: 'orders', args: {} });
  assert.deepEqual(rule('what is expiring in the next 2 weeks'), { tool: 'expiring_batches', args: {} });
});

test('mentionedLocations: whole names anywhere, shorthands right after any sa/at/in/for', () => {
  const said = (q) => mentionedLocations(q, locations);
  assert.deepEqual(said('meron pa bang keybord sa cafeteria?'), ['Cafeteria']);
  assert.deepEqual(said('sa lab 2 ilan pa phone natin'), ['Laboratory 2']);
  assert.deepEqual(said('stock sa hotdog sa cafe karon'), ['Cafeteria']);
  assert.deepEqual(said('how many phones at Store A'), ['Store A']);
  assert.deepEqual(said('naa pa ba ang mous pad?'), []);
  assert.deepEqual(said('orders sa miaging semana'), []);
  assert.deepEqual(said('phone sa lab').sort(), ['Laboratory 1', 'Laboratory 2']);
  assert.deepEqual(said('hotdog sa cafeteria ug sa lab 1').sort(), ['Cafeteria', 'Laboratory 1']);
});

test('auditWords: audited tables and change verbs named in the question', () => {
  assert.deepEqual(auditWords('kinsa nag-delete sa products'), { tables: ['products'], actions: ['DELETE'] });
  assert.deepEqual(auditWords('anong binago sa users table ngayong linggo'), { tables: ['users'], actions: ['UPDATE'] });
  assert.deepEqual(auditWords('unsay gi-insert sa batches gahapon'), { tables: ['product_batches'], actions: ['INSERT'] });
  assert.deepEqual(auditWords('gitangtang nga produkto'), { tables: ['products'], actions: ['DELETE'] });
  assert.deepEqual(auditWords('who has an account'), { tables: ['users'], actions: [] });
  assert.deepEqual(auditWords('gi-edit nga product_stock'), { tables: ['product_stock'], actions: ['UPDATE'] });
  assert.deepEqual(auditWords('idinagdag na adjustment'), { tables: ['stock_adjustments'], actions: ['INSERT'] });
  assert.deepEqual(auditWords('created or deleted orders').actions.sort(), ['DELETE', 'INSERT']);
  assert.deepEqual(auditWords('products and users binura').tables.sort(), ['products', 'users']);
  assert.deepEqual(auditWords('audit changes last 3 days'), { tables: [], actions: [] });
});

test('asksRevenue: sales, revenue, income and profit questions, not stock value or spending', () => {
  for (const q of ['how much money did we make this month', 'pila among kita karong bulana', 'magkano kinita ngayong buwan',
    'unsay profit sa hotdog', 'total sales last week', 'what is our revenue', 'income this month']) assert.ok(asksRevenue(q), q);
  for (const q of ['total value sa tanan stock in pesos', 'how much did we spend on suppliers', 'pinakamabenta karong semana',
    'makita ba nako ang orders', 'low stock']) assert.ok(!asksRevenue(q), q);
});

test('activity phrasings pick recent_activity for admins, with days from the time words later', () => {
  for (const q of ['ano ginawa ng staff kahapon', 'unsay gibuhat sa staff gahapon', 'what did maria do today', 'kinsay nag-login karon',
    'sino ang gumawa nito', 'activity sa mga user']) {
    assert.deepEqual(rule(q, 'super_admin'), { tool: 'recent_activity', args: {} }, q);
    assert.deepEqual(rule(q, 'admin'), { tool: 'recent_activity', args: {} }, q);
    assert.equal(rule(q, 'staff'), null, q);
  }
  // A location cannot be filtered by the tool; an audit question (table + change verb) goes to the AI.
  assert.equal(rule('activity sa cafeteria', 'super_admin'), null);
  assert.equal(rule('ano ginawa ng admin sa products, may binura ba', 'super_admin'), null);
  // "what did we sell" is not activity.
  assert.equal(rule('what did we sell yesterday', 'super_admin'), null);
});

test('asksExpired: past-tense expiry forms, unless a negation sits right before them', () => {
  for (const q of ['gae sab ko atong mga na expired na', 'expired na', 'i meant to say that its expired. NOt expiring', 'na-expire na',
    'naexpire ba', 'nag-expire na', 'nag expire na ang gatas', 'lapas na sa expiry', 'nag-expired', 'already expired', 'past expiry',
    'expired na ba?', 'expired, not expiring']) {
    assert.equal(asksExpired(q), true, q);
  }
  for (const q of ['unsay ma-expire karong bulana', 'not expired', 'dili expired', 'wala pa na-expire', 'expiring, not expired',
    'mag-expire na ba', 'not yet expired', 'hindi pa expired', 'what is expiring this month?']) {
    assert.equal(asksExpired(q), false, q);
  }
});
