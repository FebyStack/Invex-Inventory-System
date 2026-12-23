const askModel = require('../models/askModel');
const reportModel = require('../models/reportModel');
const forecastModel = require('../models/forecastModel');
const { can } = require('../src/utils/capabilities');

const MAX_STRING = 100;

const str = (description) => ({ type: 'string', description });
const int = (description, min, max, def) => ({ type: 'integer', description, minimum: min, maximum: max, ...(def === undefined ? {} : { default: def }) });
const location = str('Site name or code. Leave out for the user\'s own site.');
const col = (key, label) => ({ key, label });

// Each page and each query names the capability it needs, as the routes and the app's menu do.
const PAGES = [
  ['dashboard', 'Dashboard', '/dashboard'], ['products', 'Products', '/products'],
  ['categories', 'Categories', '/categories'], ['suppliers', 'Suppliers', '/suppliers'],
  ['locations', 'Sites', '/locations', 'sites.all'], ['batches', 'Lots', '/batches'],
  ['counts', 'Counts', '/counts'],
  ['orders', 'Records', '/records'],
  ['reports', 'Reports', '/reports', 'analytics.view'], ['import-export', 'Import / Export', '/import-export'],
  ['stock-history', 'Stock History', '/stock-history'], ['profile', 'Profile', '/profile'],
  ['forecast', 'Forecast', '/forecast', 'analytics.view'], ['users', 'Staff', '/users', 'users.staff'],
  // Activity and the audit trail are two tabs of one Logs page; the old keys stay so saved questions keep working.
  ['logs', 'Logs', '/logs', 'logs.view'], ['activity-log', 'Activity Log', '/logs', 'logs.view'],
  ['audit-logs', 'Audit Logs', '/logs?tab=audit', 'logs.view'],
].map(([key, label, route, needs = 'records.view']) => ({ key, label, route, needs }));

const stockColumns = [col('product_name', 'Product'), col('sku', 'Code'), col('location_name', 'Site')];

// `stock`: the columns that say how much there is; empty of what somebody has to count first.
const tool = (t) => ({ private: false, needsProduct: false, migration: null, needs: 'records.view', stock: [], ...t });

// The Forecast page's horizons. An integer parameter with an enum snaps any other number to the nearest value.
const HORIZONS = [7, 14, 30, 60, 90];
const nearest = (values, n) => values.reduce((best, v) => (Math.abs(v - n) < Math.abs(best - n) ? v : best));

const TOOLS = [
  tool({
    name: 'stock_of_product', label: 'Stock of a product',
    description: 'How much stock of one product is on hand, and its low level. Use it for every question about how many of one product are left or whether it is still in stock. English: how many ... left, do we still have, is there any ... left. Tagalog: ilan pa, ilan na lang, meron pa ba, may natitira pa ba. Not for when it will run out or how long it will last (run_out). Bisaya: pila pa ang nabilin, pila nalang, naa pa ba, naa pay stock.',
    parameters: { product: str('Product name or code.'), location },
    required: ['product'], needsProduct: true,
    columns: [...stockColumns, col('on_hand', 'On hand'), col('expired', 'Expired'), col('low_level', 'Low level')],
    stock: ['on_hand', 'expired'],
    link: ({ product }) => `/products${product ? `?focus=${product.id}` : ''}`,
    run: ({ product, locationId }) => askModel.stockOfProduct(product.id, locationId),
  }),
  tool({
    name: 'low_stock', label: 'Low stock',
    description: 'Products at or below their low level now. Not for when stock will run out, how long it will last or how much to reorder (run_out answers those). Bisaya: hapit na mahurot, kulang og stock, unsay kinahanglan i-order.',
    parameters: { location },
    columns: [...stockColumns, col('current_stock', 'Usable'), col('low_level', 'Low level')],
    stock: ['current_stock'],
    link: () => '/reports#low-stock',
    run: ({ locationId }) => reportModel.getLowStock({ location_id: locationId }),
  }),
  tool({
    name: 'expiring_batches', label: 'Expiring batches',
    description: 'Batch expiry, with status "expiring" (the default: batches that expire from today up to a number of days ahead) or "expired" (batches already past their expiry date that still hold stock; days then means expired within the last days, only when the question gives a time). Expiring, English: what expires this month, expiring soon; Tagalog: ano ang mag-e-expire, malapit nang mag-expire. Expired, English: what has expired, already expired, past expiry; Tagalog: ano ang nag-expire na, expired na. Bisaya: unsay ma-expire, hapit na ma-expire (expiring); unsay na-expire na, expired na, lapas na sa expiry (expired).',
    parameters: {
      status: { type: 'string', enum: ['expiring', 'expired'], description: 'expiring (default) or expired.' },
      days: int('Look-ahead in days (expiring), or look-back (expired).', 1, 365, 30),
      location,
    },
    columns: [...stockColumns.slice(0, 2), col('batch_no', 'Batch'), stockColumns[2], col('quantity', 'Quantity'), col('expiry_date', 'Expiry date'), col('days_until_expiry', 'Days left')],
    stock: ['quantity'],
    link: () => '/batches',
    run: ({ args, locationId }) => askModel.expiringBatches({ days: args.days, locationId, status: args.status }),
  }),
  tool({
    name: 'product_movements', label: 'Product movements',
    description: 'Stock movements of one product over the last days. Bisaya: unsay nahitabo sa stock, lihok sa stock, kinsa nagkuha.',
    parameters: { product: str('Product name or code.'), days: int('Look-back in days.', 1, 365, 30), location },
    required: ['product'], needsProduct: true,
    columns: [col('movement_date', 'Date'), ...stockColumns, col('quantity_change', 'Change'), col('source_type', 'Type')],
    link: ({ product }) => `/stock-history?product_id=${product.id}`,
    run: ({ args, product, locationId, hide }) => askModel.productMovements({ productId: product.id, days: args.days, from: args.from, to: args.to, locationId, hide }),
  }),
  tool({
    name: 'orders', label: 'Orders',
    description: 'Recent orders, optionally of one type: IN for stock that came in (nisulod, gidawat), OUT for stock that went out (nigawas, gipagawas), TRANSFER for stock moved between sites (gibalhin). Bisaya: unsa nga mga order, pila ka order, mga gi-transfer.',
    parameters: { type: { type: 'string', enum: ['IN', 'OUT', 'TRANSFER'] }, days: int('Look-back in days.', 1, 365, 30), location },
    columns: [col('order_date', 'Date'), col('order_type', 'Type'), col('reference_no', 'Reference'), col('source_location_name', 'From'), col('destination_location_name', 'To'), col('item_count', 'Items'), col('total_quantity', 'Total quantity')],
    link: () => '/records',
    run: ({ args, locationId, hide }) => askModel.orders({ type: args.type, days: args.days, from: args.from, to: args.to, locationId, hide }),
  }),
  tool({
    name: 'top_movers', label: 'Fast or slow movers',
    description: 'Products that sell out fastest or slowest. Bisaya: kusog mahalin, hinay mahalin, dili mahalin.',
    parameters: { direction: { type: 'string', enum: ['fast', 'slow'] }, days: int('Look-back in days.', 7, 365, 30), location, limit: int('How many rows.', 1, 20, 10) },
    required: ['direction'], migration: '011_ask.sql',
    columns: [...stockColumns, col('units_out', 'Units out'), col('on_hand', 'Can be used')],
    stock: ['units_out', 'on_hand'], // what went out can be all there was
    link: () => '/reports#movement-log',
    run: ({ args, locationId }) => askModel.topMovers({ direction: args.direction, days: args.days, locationId, limit: args.limit }),
  }),
  tool({
    name: 'run_out', label: 'Run-out forecast',
    description: 'When stock will run out at its recent rate of use, how many days it will last, and how much to reorder: the same numbers as the Forecast page. With a product, that product at each site; without one, every product that runs out within the horizon. English: when will ... run out, how long will ... last, what should I reorder, how much to reorder. Tagalog: kailan mauubos, gaano katagal tatagal. Bisaya: kanus-a mahurot, mahurot kanus-a, pila ka adlaw pa, unsay i-reorder.',
    parameters: {
      product: str('Product name or code. Leave out for every product.'),
      location,
      horizon: { ...int('Days the suggested reorder should cover.', 7, 90, 30), enum: HORIZONS },
    },
    migration: '010_forecast.sql',
    columns: [...stockColumns, col('on_hand', 'On hand'), col('expired', 'Expired'), col('avg_daily_usage', 'Used per day'), col('days_left', 'Days left'),
      col('runs_out_on', 'Runs out on'), col('suggested_reorder', 'Suggested reorder')],
    stock: ['on_hand', 'expired', 'avg_daily_usage', 'days_left', 'runs_out_on', 'suggested_reorder'],
    link: () => '/forecast',
    // One product: its every location. Otherwise only what runs out within the horizon (a reorder is suggested).
    // What somebody still has to count (`closed`) is never in it: being there would say how much there is, about.
    run: async ({ args, product, locationId, closed }) => {
      const rows = await forecastModel.list(locationId, args.horizon);
      return product ? rows.filter((r) => r.product_id === product.id) : rows.filter((r) => r.suggested_reorder > 0 && !closed?.has(r.product_id));
    },
  }),
  tool({
    name: 'recent_activity', label: 'Recent activity', private: true,
    description: 'Latest activity log entries: what users did, who logged in. English: what did X do, who logged in, activity of. Tagalog: ano ginawa ng, sino ang gumawa, sino ang nag-login. Bisaya: unsay gibuhat sa, kinsay nag-login, activity sa, kinsa ang nag-usab, unsay gihimo karon, ulahing activity.',
    parameters: { action: str('Activity action, for example STOCK_IN.'), days: int('Look-back in days.', 1, 365, 7), limit: int('How many rows.', 1, 50, 20) },
    needs: 'logs.view',
    columns: [col('created_at', 'Time'), col('username', 'User'), col('action', 'Action'), col('entity_type', 'Entity'), col('entity_id', 'Entity ID'), col('location_name', 'Site')],
    link: () => '/logs',
    run: ({ args, locationId }) => askModel.recentActivity({ action: args.action, days: args.days, limit: args.limit, locationId }),
  }),
  tool({
    name: 'audit_changes', label: 'Audit changes', private: true,
    description: 'Latest row changes from the audit trail. Bisaya: unsay giusab sa database, kinsa ang nag-delete, audit sa kausaban.',
    parameters: { table: str('Table name.'), action: { type: 'string', enum: ['INSERT', 'UPDATE', 'DELETE'] }, days: int('Look-back in days.', 1, 365, 7), limit: int('How many rows.', 1, 50, 20) },
    needs: 'logs.view', migration: '005_audit_logs.sql and 009_views.sql',
    columns: [col('changed_at', 'Time'), col('table_name', 'Table'), col('record_id', 'Record ID'), col('action', 'Action'), col('changed_by_name', 'Changed by')],
    link: () => '/logs?tab=audit',
    run: ({ args }) => askModel.auditChanges({ table: args.table, action: args.action, days: args.days, limit: args.limit }),
  }),
  tool({
    name: 'open_page', label: 'Open a page',
    description: 'Open a page of the app. Bisaya: ablihi ang, ipakita ang page, adto sa.',
    parameters: { page: { type: 'string', enum: PAGES.map((p) => p.key) } },
    required: ['page'], columns: [],
  }),
  // Layers 3 and 4 run no fixed query: askService sends them to askSql (an AI-written SELECT over the ask views) and askHelp.
  tool({
    name: 'query_data', label: 'Custom query',
    description: 'ONLY when none of the other tools can answer; never for the stock of one product, low stock, expiry, orders, movements or fast/slow sellers. Other questions about the inventory data: totals, counts, lists, comparisons, categories, products, batches, corrections, order lines. Bisaya: pila tanan, ilista ang, itandi.',
    parameters: {}, columns: [],
  }),
  tool({
    name: 'general_help', label: 'Help',
    description: 'Questions that are not about the inventory data: how to use Invex, inventory advice, greetings. Never for when stock will run out or how much to reorder (run_out). Bisaya: unsaon pag, giunsa, kumusta.',
    parameters: {}, columns: [],
  }),
];

const toolsForRole = (role) => TOOLS.filter((t) => can(role, t.needs));
const getTool = (name) => TOOLS.find((t) => t.name === name);

// Optional parameters also accept null: gpt-oss sends null for an argument the question does not give.
const nullable = (spec) => ({ ...spec, type: [spec.type, 'null'], ...(spec.enum ? { enum: [...spec.enum, null] } : {}) });

const toGroqTools = (tools, role) => tools.map((t) => {
  const parameters = { ...t.parameters };
  if (t.name === 'open_page') {
    parameters.page = { type: 'string', enum: PAGES.filter((p) => can(role, p.needs)).map((p) => p.key) };
  }
  const required = t.required || [];
  const properties = Object.fromEntries(Object.entries(parameters).map(([k, spec]) => [k, required.includes(k) ? spec : nullable(spec)]));
  return {
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: { type: 'object', properties, required, additionalProperties: false },
    },
  };
});

const validateArgs = (t, raw) => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
  const args = {};
  for (const [key, spec] of Object.entries(t.parameters)) {
    const value = raw[key];
    const required = (t.required || []).includes(key);
    if (spec.type === 'integer') {
      const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      if (typeof n === 'number' && Number.isFinite(n)) args[key] = Math.min(spec.maximum, Math.max(spec.minimum, Math.round(n)));
      else if (spec.default !== undefined) args[key] = spec.default;
      if (spec.enum && args[key] !== undefined) args[key] = nearest(spec.enum, args[key]);
    } else if (spec.enum) {
      if (value === undefined || value === null || value === '') {
        if (required) return { ok: false };
        continue;
      }
      const match = typeof value === 'string' && spec.enum.find((e) => e.toLowerCase() === value.trim().toLowerCase());
      if (!match) return { ok: false };
      args[key] = match;
    } else {
      const s = typeof value === 'string' ? value.trim().slice(0, MAX_STRING) : '';
      if (s) args[key] = s;
    }
    if (required && args[key] === undefined) return { ok: false };
  }
  return { ok: true, args };
};

const pickColumns = (t, rows) => rows.map((row) => Object.fromEntries(t.columns.map((c) => [c.key, row[c.key]])));

module.exports = { TOOLS, PAGES, toolsForRole, getTool, toGroqTools, validateArgs, pickColumns };
