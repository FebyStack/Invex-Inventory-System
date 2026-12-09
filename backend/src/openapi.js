// OpenAPI describes the HTTP routes. Controllers and middleware still validate and authorize every request.
const text = { type: 'string' };
const date = { type: 'string', format: 'date' };
const count = { type: 'integer', minimum: 0 };
const id = { type: 'integer', minimum: 1 };
const amount = { type: 'number', minimum: 0 };
const boolean = { type: 'boolean' };
const email = { type: 'string', format: 'email' };
const password = { type: 'string', format: 'password', writeOnly: true };
const newPassword = { ...password, minLength: 12 };
const choice = (...values) => ({ type: 'string', enum: values });
const object = (properties, required = []) => ({
  type: 'object',
  properties,
  ...(required.length && { required }),
});
const list = (items) => ({ type: 'array', minItems: 1, items });
const json = (schema, extra = {}) => ({ 'application/json': { schema, ...extra } });
const body = (schema, options = {}) => ({
  required: options.required ?? true,
  content: json(schema, options.examples && { examples: options.examples }),
});
const query = (name, schema = text, required = false) => ({ name, in: 'query', schema, required });
const location = query('location_id', id);
const days = query('days', { ...id, default: 30 });
const pagination = [query('limit', id), query('offset', count)];
const orderType = choice('IN', 'OUT', 'TRANSFER');
const adjustmentType = choice('INCREASE', 'DECREASE', 'TRANSFER');
const horizon = { type: 'integer', enum: [7, 14, 30, 60, 90], default: 30 };
const forecastQuery = [location, query('horizon', horizon)];
const binary = { type: 'string', format: 'binary' };

const errorSchema = object({ success: boolean, message: text, code: text }, ['success', 'message']);
const errors = {
  400: 'Invalid request or a stock rule rejected the operation.',
  401: 'Missing, invalid or expired access token.',
  403: 'The account lacks the required role, profile or location access.',
  404: 'The requested record was not found.',
  409: 'The request conflicts with existing inventory data.',
  429: 'Too many requests or the summary is still in its cooldown window.',
  503: 'The service or database feature is unavailable.',
};

const paths = {};
function add(tag, path, method, summary, options = {}) {
  const {
    publicRoute = false, role, description, parameters = [], requestBody,
    status = 200, response, failures = [],
  } = options;
  const pathParameters = path.includes('{id}')
    ? [{ name: 'id', in: 'path', required: true, schema: id }]
    : [];
  const responses = { [status]: response ?? { description: status === 201 ? 'Created.' : 'Successful response.' } };
  for (const code of new Set([...(publicRoute ? [] : [401, 403]), ...failures])) {
    responses[code] = { description: errors[code], content: json(errorSchema) };
  }

  paths[path] ??= {};
  paths[path][method] = {
    tags: [tag],
    summary,
    ...(role || description ? { description: [
      role && `Required role: ${role}.`,
      description,
    ].filter(Boolean).join(' ') } : {}),
    ...(publicRoute && { security: [] }),
    ...(pathParameters.length || parameters.length ? { parameters: [...pathParameters, ...parameters] } : {}),
    ...(requestBody && { requestBody }),
    responses,
  };
}

const health = { publicRoute: true, response: {
  description: 'API status and database connectivity.',
  content: json(object({ status: text, database: choice('ok', 'error', 'not_configured'), timestamp: {
    type: 'string', format: 'date-time',
  }, name: text, version: text })),
} };
add('Health', '/health', 'get', 'Check the API and database connection', health);

const identity = { username: text, full_name: text, email };
const tokens = { success: boolean, token: text, refresh_token: text, expires_at: count };
const loginResponse = {
  description: 'Use the token field in Authorize to test protected operations.',
  content: json(object({ ...tokens, message: text, user: { type: 'object' } }, ['success', 'token'])),
};
add('Auth', '/auth/login', 'post', 'Sign in and get an access token', {
  publicRoute: true,
  description: 'Supply a username and password. Email can be used in place of username when Supabase Auth is configured.',
  requestBody: body(object({ username: text, email, password }, ['password']), { examples: {
    username: { summary: 'Sign in by username', value: { username: 'your-test-username', password: 'your-test-password' } },
    email: { summary: 'Sign in by email (Supabase Auth)', value: { email: 'tester@example.test', password: 'your-test-password' } },
  } }),
  response: loginResponse,
  failures: [400, 401, 403, 503],
});
add('Auth', '/auth/register', 'post', 'Register a staff account', {
  publicRoute: true, status: 201,
  description: 'A super admin must assign the account to a location before it can use inventory endpoints.',
  requestBody: body(object({ ...identity, password: newPassword, role: choice('staff') },
    ['username', 'full_name', 'email', 'password'])),
  failures: [400, 403, 503],
});
add('Auth', '/auth/refresh', 'post', 'Refresh a Supabase access token', {
  publicRoute: true, requestBody: body(object({ refresh_token: password }, ['refresh_token'])),
  response: { description: 'New session tokens.', content: json(object(tokens, ['success', 'token'])) },
  failures: [400, 401, 503],
});
add('Auth', '/auth/logout', 'post', 'Sign out');
add('Auth', '/auth/me', 'get', 'Get the signed-in account');
add('Auth', '/auth/change-password', 'put', 'Change the signed-in account password', {
  requestBody: body(object({ current_password: password, new_password: newPassword }, ['current_password', 'new_password'])),
  failures: [400, 503],
});

const superAdmin = 'super_admin';

// The standard resources all have list, detail, create and delete routes. Some also have an update route.
function resource(tag, path, label, { fields, required, updateFields, listParameters, readRole, createRole = superAdmin }) {
  add(tag, path, 'get', `List ${tag.toLowerCase()}`, { role: readRole, parameters: listParameters });
  add(tag, `${path}/{id}`, 'get', `Get a ${label}`, { role: readRole, failures: [404] });
  add(tag, path, 'post', `Create a ${label}`, {
    role: createRole, status: 201, requestBody: body(object(fields, required)), failures: [400],
  });
  if (updateFields) {
    add(tag, `${path}/{id}`, 'put', `Update a ${label}`, {
      role: superAdmin, requestBody: body(object(updateFields)), failures: [400, 404],
    });
  }
  add(tag, `${path}/{id}`, 'delete', `Delete a ${label}`, { role: superAdmin, failures: [404] });
}

const category = { name: text, description: text, color: { ...text, example: '#336699' } };
resource('Categories', '/categories', 'category', { fields: category, required: ['name'], updateFields: category });

const address = { address_line: text, barangay: text, city: text, province: text, postal_code: text };
const supplier = { name: text, contact_person: text, phone: text, email, ...address };
resource('Suppliers', '/suppliers', 'supplier', { fields: supplier, required: ['name'], updateFields: supplier });

const reasonType = choice('INCREASE', 'DECREASE', 'BOTH');
resource('Reason codes', '/reason-codes', 'reason code', {
  fields: { code: text, description: text, adjustment_type: reasonType },
  required: ['code', 'description', 'adjustment_type'],
  listParameters: [query('type', reasonType)],
});

const locationFields = { name: text, code: text, type: choice('warehouse', 'store', 'storeroom'), color: category.color, ...address };
resource('Locations', '/locations', 'location', {
  fields: locationFields, required: ['name', 'type'], updateFields: locationFields,
});
add('Locations', '/locations/summary', 'get', 'Get location stock totals');
add('Locations', '/locations/inventory-matrix', 'get', 'Get the inventory matrix by location');
add('Locations', '/locations/import-stock', 'post', 'Receive stock into selected locations', {
  role: superAdmin, status: 201, failures: [400, 404],
  requestBody: body(object({
    product_id: id, notes: text, allocations: list(object({ location_id: id, quantity: id }, ['location_id', 'quantity'])),
  }, ['product_id', 'allocations'])),
});

const productDetails = {
  name: text, category_id: id, supplier_id: { ...id, nullable: true }, unit_price: amount,
  unit_of_measure: { ...text, example: 'pcs' }, reorder_level: count, expiry_date: date,
};
const stockedProduct = { ...productDetails, location_id: id, initial_quantity: count };
const productOptions = { track_expiry: boolean, notes: { ...text, nullable: true } };
resource('Products', '/products', 'product', {
  fields: { ...stockedProduct, ...productOptions }, required: ['name', 'location_id', 'category_id', 'unit_price'],
  updateFields: { ...productDetails, ...productOptions, sku: text },
  listParameters: [query('search'), query('category_id', id), query('supplier_id', id), location],
  createRole: 'super_admin or sub_admin',
});
add('Products', '/products/next-sku', 'get', 'Get the next SKU for a location', {
  parameters: [query('location_id', id, true)], failures: [400, 404],
});
add('Products', '/products/{id}/stock', 'get', 'Get stock for a product');
add('Products', '/products/{id}/history', 'get', 'Get stock movement history for a product', { parameters: [location] });
add('Products', '/products/{id}/set-stock', 'post', 'Set a product’s total stock', {
  requestBody: body(object({ target_quantity: count, location_id: id }, ['target_quantity'])),
  failures: [400, 404, 409],
});
add('Products', '/products/{id}/adjust-stock', 'post', 'Set a product’s stock at specific locations', {
  requestBody: body(object({
    changes: list(object({ location_id: id, target_quantity: count }, ['location_id', 'target_quantity'])),
  }, ['changes'])),
  failures: [400, 404, 409],
});

const batch = { batch_no: text, quantity: count, expiry_date: date };
const batchCreate = { product_id: id, location_id: id, ...batch };
resource('Batches', '/batches', 'batch', {
  fields: batchCreate, required: Object.keys(batchCreate), updateFields: batch,
});
add('Batches', '/batches/expiring', 'get', 'List expiring batches', { parameters: [days] });

const dates = [query('date_from', date), query('date_to', date)];
const orderLine = object({
  product_id: id, quantity: id, unit_price: amount, batch_id: id, batch_no: text, expiry_date: date,
}, ['product_id', 'quantity']);
add('Orders', '/orders', 'get', 'List orders', {
  parameters: [location, query('order_type', orderType), ...dates],
});
add('Orders', '/orders/{id}', 'get', 'Get an order', { failures: [404] });
add('Orders', '/orders', 'post', 'Create a stock-in, stock-out or transfer order', {
  status: 201, failures: [400, 404, 409],
  description: 'Stock-in requires a destination. Stock-out requires a source. Transfers require both. Replace example IDs with records in your test database.',
  requestBody: body(object({
    order_type: orderType, source_location_id: id, destination_location_id: id,
    supplier_id: id, reference_no: text, notes: text, items: list(orderLine),
  }, ['order_type', 'items']), { examples: {
    stockIn: { summary: 'Stock in', value: { order_type: 'IN', destination_location_id: 1, items: [{ product_id: 1, quantity: 5, unit_price: 25 }] } },
    stockOut: { summary: 'Stock out', value: { order_type: 'OUT', source_location_id: 1, items: [{ product_id: 1, quantity: 2, unit_price: 25 }] } },
    transfer: { summary: 'Transfer order', value: { order_type: 'TRANSFER', source_location_id: 1, destination_location_id: 2, items: [{ product_id: 1, quantity: 2, unit_price: 25 }] } },
  } }),
});
add('Orders', '/orders/{id}', 'put', 'Update order reference and notes', {
  role: superAdmin, requestBody: body(object({ reference_no: text, notes: text })), failures: [404],
});
add('Orders', '/orders/{id}', 'delete', 'Reverse and delete an order', { role: superAdmin, failures: [400, 404, 409] });

add('Transfers', '/transfers', 'get', 'List inter-location transfers', {
  parameters: ['product_id', 'from_location_id', 'to_location_id', 'transferred_by'].map(name => query(name, id)).concat(dates),
});
add('Transfers', '/transfers/{id}', 'get', 'Get an inter-location transfer', { failures: [404] });
add('Transfers', '/transfers', 'post', 'Transfer stock between locations', {
  status: 201, failures: [400, 404, 409],
  requestBody: body(object({
    product_id: id, from_location_id: id, to_location_id: id, batch_id: id, quantity: id, notes: text,
  }, ['product_id', 'from_location_id', 'to_location_id', 'quantity'])),
});
add('Transfers', '/transfers/{id}', 'delete', 'Reverse and delete a transfer', { role: superAdmin, failures: [400, 404, 409] });

add('Adjustments', '/adjustments', 'get', 'List stock adjustments', {
  parameters: [location, query('product_id', id), query('adjustment_type', adjustmentType)],
});
add('Adjustments', '/adjustments/{id}', 'get', 'Get a stock adjustment', { failures: [404] });
add('Adjustments', '/adjustments', 'post', 'Increase, decrease or transfer stock', {
  description: 'TRANSFER requires to_location_id. Use a reason code valid for the adjustment type.',
  status: 201, failures: [400, 404, 409],
  requestBody: body(object({
    product_id: id, location_id: id, to_location_id: id, batch_id: id,
    adjustment_type: adjustmentType, quantity_change: id, reason_code_id: id, notes: text,
  }, ['product_id', 'location_id', 'adjustment_type', 'quantity_change', 'reason_code_id'])),
});
add('Adjustments', '/adjustments/{id}', 'delete', 'Reverse and delete an adjustment', { role: superAdmin, failures: [400, 404, 409] });

const user = { ...identity, password: newPassword, role: choice('staff', 'sub_admin', 'super_admin'), location_id: { ...id, nullable: true } };
resource('Users', '/users', 'user', {
  fields: user, required: ['username', 'full_name', 'password', 'role'],
  updateFields: user, readRole: superAdmin,
});

add('Reports', '/reports/dashboard', 'get', 'Get dashboard data', { parameters: [days] });
add('Reports', '/reports/low-stock', 'get', 'List low-stock products', { parameters: [location] });
add('Reports', '/reports/expiring', 'get', 'Get the expiring batches report', { parameters: [location, days] });
add('Reports', '/reports/stock-summary', 'get', 'Get the stock summary');
add('Reports', '/reports/movement-log', 'get', 'List stock movements', { parameters: [location, ...pagination] });
add('Reports', '/dashboard/urgent-batches', 'get', 'List urgent batches for the dashboard', { parameters: [days] });

add('Forecast', '/forecast', 'get', 'Get stock run-out and reorder estimates', { parameters: forecastQuery, failures: [400, 503] });
add('Forecast', '/forecast/summary', 'get', 'Get a saved forecast summary', { parameters: forecastQuery, failures: [400, 503] });
add('Forecast', '/forecast/summary', 'post', 'Generate a forecast summary', {
  requestBody: body(object({ location_id: id, horizon }), { required: false }), failures: [400, 429, 503],
});

add('Import and export', '/import/products', 'post', 'Upload a CSV or Excel file for preview', {
  role: superAdmin, requestBody: {
    required: true,
    content: { 'multipart/form-data': { schema: object({ file: binary }, ['file']) } },
  },
  failures: [400],
});
add('Import and export', '/import/products/commit', 'post', 'Commit the reviewed product import rows', {
  role: superAdmin, status: 201, failures: [400, 409],
  requestBody: body(object({ rows: list(object(stockedProduct, ['name', 'location_id', 'category_id', 'unit_price'])) }, ['rows'])),
});
const download = {
  description: 'CSV or Excel file.',
  content: {
    'text/csv': { schema: binary },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { schema: binary },
  },
};
for (const [path, label] of Object.entries({
  products: 'products', 'stock-report': 'the stock report', 'movement-log': 'the movement log', forecast: 'the forecast',
})) {
  add('Import and export', `/export/${path}`, 'get', `Export ${label}`, {
    parameters: [query('format', { ...choice('csv', 'xlsx'), default: 'csv' }), ...(path === 'forecast' ? forecastQuery : [location])],
    response: download,
  });
}

add('Notifications', '/notifications', 'get', 'List active notifications');
add('Notifications', '/notifications/{id}/read', 'post', 'Mark a notification as read');
add('Notifications', '/notifications/read-all', 'post', 'Mark all notifications as read');
add('Notifications', '/notifications/scan', 'post', 'Scan inventory for alerts', { role: superAdmin });

const logDates = [query('start_date', date), query('end_date', date)];
add('Logs', '/activity-logs', 'get', 'Filter activity logs', {
  role: superAdmin,
  parameters: [query('user_id', id), query('action'), query('entity_type'), location, query('search'), ...logDates, ...pagination],
});
add('Logs', '/activity-logs/facets', 'get', 'List available activity log filters', { role: superAdmin });
add('Logs', '/audit-logs', 'get', 'Filter database audit records', {
  role: superAdmin, failures: [400],
  parameters: [query('table_name'), query('action', choice('INSERT', 'UPDATE', 'DELETE')), query('changed_by', count), ...logDates, ...pagination],
});

const toolChoice = object({ tool: text, params: { type: 'object' } }, ['tool', 'params']);
add('Ask Invex', '/ask', 'get', 'Check whether Ask Invex is configured');
add('Ask Invex', '/ask', 'post', 'Ask an inventory question', {
  requestBody: body(object({
    question: { ...text, maxLength: 300, example: 'Which products are low in stock?' },
    history: { type: 'array', maxItems: 3, items: object({ question: text, ...toolChoice.properties }, ['question']) },
    choice: toolChoice, retry: boolean, rejected: toolChoice,
  }, ['question']), { examples: { lowStock: { value: { question: 'Which products are low in stock?' } } } }),
  failures: [400, 429, 503],
});

module.exports = {
  openapi: '3.0.3',
  info: { title: 'Invex API', version: '1.0.0', description: 'Test the API using a test account and database.' },
  servers: [{ url: '/api' }],
  security: [{ bearerAuth: [] }],
  components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
  paths,
};
