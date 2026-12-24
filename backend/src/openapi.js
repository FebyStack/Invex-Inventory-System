// OpenAPI describes the HTTP routes. Controllers and middleware still validate and authorize every request.
const { rolesWith } = require('./utils/capabilities');
const { isLimited } = require('../middleware/limits');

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
const location = query('location_id', id); // without `sites.all`: only the person's own site
const days = query('days', { ...id, default: 30 });
const pagination = [query('limit', id), query('offset', count)];
const orderType = choice('IN', 'OUT', 'TRANSFER');
const recordKind = choice('stock_in', 'stock_out', 'correction', 'transfer', 'write_off', 'count');
const horizon = { type: 'integer', enum: [7, 14, 30, 60, 90], default: 30 };
const forecastQuery = [location, query('horizon', horizon)];
const binary = { type: 'string', format: 'binary' };

const errorSchema = object({ success: boolean, message: text, code: text }, ['success', 'message']);
const errors = {
  400: 'Invalid request or a stock rule rejected the operation.',
  401: 'Missing, invalid or expired access token.',
  403: 'The account may not do this, or not at this site.',
  404: 'The requested record was not found.',
  409: 'The request conflicts with existing inventory data.',
  413: 'Too many records or too much data in one request.',
  429: 'Too many tries, questions or requests, or the summary is still in its cooldown window. Retry-After, retry_after_seconds or retry_after says how long to wait.',
  503: 'The service or database feature is unavailable.',
};

const paths = {};
function add(tag, path, method, summary, options = {}) {
  const {
    publicRoute = false, needs, description, parameters = [], requestBody,
    status = 200, response, failures = [],
  } = options;
  const pathParameters = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({ name, in: 'path', required: true, schema: { side: choice('front', 'back'), kind: recordKind }[name] ?? id }));
  const responses = { [status]: response ?? { description: status === 201 ? 'Created.' : 'Successful response.' } };
  for (const code of new Set([...(publicRoute ? [] : [401, 403]), ...(isLimited(method, path) ? [429] : []), ...failures])) {
    responses[code] = { description: errors[code], content: json(errorSchema) };
  }

  paths[path] ??= {};
  paths[path][method] = {
    tags: [tag],
    summary,
    ...(needs || description ? { description: [
      needs && `Needs ${needs}: ${rolesWith(needs).join(', ')}.`,
      description,
    ].filter(Boolean).join(' ') } : {}),
    ...(publicRoute && { security: [] }),
    ...(pathParameters.length || parameters.length ? { parameters: [...pathParameters, ...parameters] } : {}),
    ...(requestBody && { requestBody }),
    responses,
  };
}

add('Health', '/health', 'get', 'Is the API up, and its database reachable and up to date?', {
  publicRoute: true, failures: [503],
  response: { description: 'All of it works. 503 with the code UPDATING: the database misses a migration.', content: json(object({ ok: boolean }, ['ok'])) },
});

const role = choice('staff', 'admin', 'super_admin');
const person = object({
  id, username: text, full_name: text, email, role, location_id: { ...id, nullable: true }, location_name: { ...text, nullable: true },
  capabilities: { type: 'array', items: text },
});
const signedIn = {
  description: 'Use the token field in Authorize to test protected operations. It lasts 15 minutes; the session cookie renews it.',
  content: json(object({ success: boolean, token: text, expires_in: count, user: person }, ['success', 'token', 'expires_in', 'user'])),
};
add('Auth', '/auth/login', 'post', 'Sign in', {
  publicRoute: true,
  description: 'Username or email. Opens a session (cookie invex_session). After 5 wrong tries in 15 minutes from one address: 429 with retry_after in seconds.',
  requestBody: body(object({ username: text, email, password }, ['password']), { examples: {
    username: { summary: 'Sign in by username', value: { username: 'your-test-username', password: 'your-test-password' } },
    email: { summary: 'Sign in by email', value: { email: 'tester@example.test', password: 'your-test-password' } },
  } }),
  response: signedIn,
  failures: [400, 401, 403, 429, 503],
});
add('Auth', '/auth/refresh', 'post', 'Get a new access token for the session in the cookie', {
  publicRoute: true, response: signedIn, failures: [401],
  description: 'last_sync_at: when this session last got the stock of its site, or null.',
});
add('Auth', '/auth/logout', 'post', 'Sign out: end the session in the cookie', { publicRoute: true });
add('Auth', '/auth/me', 'get', 'Get the signed-in account');
const pin = { ...password, pattern: '^[0-9]{4}$', description: 'Four digits, not 0000, 1234 or four the same.' };
add('Auth', '/auth/pin', 'put', 'Set my PIN for the shared devices', {
  needs: 'stock.move', requestBody: body(object({ pin }, ['pin'])), failures: [400],
});
add('Auth', '/auth/guide-seen', 'post', 'Remember that I closed the first-use guide');
add('Auth', '/auth/change-password', 'put', 'Change the signed-in account password', {
  requestBody: body(object({ current_password: password, new_password: newPassword }, ['current_password', 'new_password'])),
  description: 'Signs out the other devices and ends the wait after wrong tries. A wrong current password counts as a wrong sign-in try: 429 after 5.',
  failures: [400, 429, 503],
});
const devices = { response: { description: 'Open sessions, last used first.', content: json(object({
  success: boolean,
  data: { type: 'array', items: object({
    id, device: { ...text, example: 'Safari on iPhone' }, created_at: text, last_used_at: text, current: boolean,
  }) },
})) } };
add('Auth', '/auth/sessions', 'get', 'List the devices I am signed in on', devices);
add('Auth', '/auth/sessions/{id}', 'delete', 'Sign out one of my devices', { failures: [404] });

// The standard resources all have list, detail, create and delete routes. Some also have an update route.
function resource(tag, path, label, { needs, fields, required, updateFields, listParameters, onDelete }) {
  add(tag, path, 'get', `List ${tag.toLowerCase()}`, { parameters: listParameters });
  add(tag, `${path}/{id}`, 'get', `Get a ${label}`, { failures: [404] });
  add(tag, path, 'post', `Create a ${label}`, {
    needs, status: 201, requestBody: body(object(fields, required)), failures: [400, 409],
  });
  if (updateFields) {
    add(tag, `${path}/{id}`, 'put', `Update a ${label}`, {
      needs, requestBody: body(object(updateFields)), failures: [400, 404, 409],
    });
  }
  add(tag, `${path}/{id}`, 'delete', `Delete a ${label}`, { needs, failures: [404], ...onDelete });
}

const category = { name: text, description: text, color: { ...text, example: '#336699' } };
resource('Categories', '/categories', 'category', { needs: 'products.edit', fields: category, required: ['name'], updateFields: category });

const address = { address_line: text, barangay: text, city: text, province: text, postal_code: text };
const supplier = { name: text, contact_person: text, phone: text, email, ...address };
resource('Suppliers', '/suppliers', 'supplier', { needs: 'products.edit', fields: supplier, required: ['name'], updateFields: supplier });

add('Reason codes', '/reason-codes', 'get', 'List the reasons of older corrections', { parameters: [query('type', choice('INCREASE', 'DECREASE', 'BOTH'))] });
add('Reason codes', '/reason-codes/{id}', 'get', 'Get a reason', { failures: [404] });

const clock = { ...text, pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$', example: '09:00', description: 'In Manila. The hourly restock message goes out from opening to closing.' };
const locationFields = { name: text, code: text, type: choice('warehouse', 'store', 'storeroom'), color: category.color, open_time: clock, close_time: clock,
  daily_counts: { ...count, maximum: 50, default: 0, description: 'How many products the site counts a day, 0 for no list; from the next list on.' }, ...address };
resource('Sites', '/locations', 'site', {
  needs: 'settings.manage', fields: locationFields, required: ['name'], updateFields: locationFields,
});
paths['/locations/{id}'].delete.description = 'Only an empty site. 409 SITE_IN_USE says what is still there: accounts that are not disabled, shared devices, products in stock, open orders, transfers that are not finished, records to review.';
add('Sites', '/locations/summary', 'get', 'Get stock totals per site');
add('Sites', '/locations/inventory-matrix', 'get', 'Get every product with its stock per site');
const upTo = (maxLength, example) => ({ type: 'string', maxLength, nullable: true, ...(example && { example }) });
const siteLevels = { low_level: count, fill_level: { ...count, description: 'Not below low_level. 0: this site never orders it.' } };
const productDetails = {
  name: { ...text, maxLength: 100 }, strength: upTo(60, '250 mg'), category_id: id, supplier_id: { ...id, nullable: true }, unit_price: amount,
  unit_of_measure: { ...text, example: 'pcs' },
};
const productCode = { ...text, maxLength: 50, example: 'P-00001' };
const stockedProduct = { ...productDetails, location_id: id, initial_quantity: count, expiry_date: { ...date, description: 'Of the first pieces.' } };
const jpeg = (limits) => ({ ...text, description: `JPEG in base64, without the data: part. ${limits}` });
const photo = object({ image: jpeg('At most 1280 px and 1.5 MB.'), thumb: jpeg('At most 320 px and 100 KB.') }, ['image', 'thumb']);
const who = {
  ...object({ user_id: id, epk: text, iv: text, ct: text }, ['user_id', 'epk', 'iv', 'ct']),
  description: 'On a shared device only: who did it, with their PIN encrypted for this request and what it contains (backend/src/utils/pinBox.js). Codes: WHO_REQUIRED, WHO_UNKNOWN, PIN_WRONG (with tries_left), PIN_LOCKED (with until), PIN_UNREADABLE, PIN_OLD_APP (close the app, open it again).',
};
const packSize = { ...id, maximum: 100000, nullable: true, description: 'How many are inside; null: not asked yet.' };
const productOptions = {
  levels: { type: 'array', items: object({ location_id: id, ...siteLevels }, ['location_id', 'low_level', 'fill_level']), description: 'A site that is left out stays as it is.' },
  form: upTo(60, 'capsule'), maker: upTo(100), track_expiry: { ...boolean, default: true },
  is_controlled: { ...boolean, default: false, description: 'Staff must scan the barcode when they take this out.' },
  photos: object({ front: photo, back: photo }),
  barcodes: { type: 'array', maxItems: 20, items: object({
    code: { ...text, description: 'Exactly as scanned.' }, pack_size: packSize,
    shared: { ...boolean, description: 'true: other products have this barcode too, and that is right. Without it 409 BARCODE_TAKEN names them in `products`.' },
  }, ['code']) },
  front_text: upTo(2000), back_text: upTo(2000), notes: upTo(2000),
};
resource('Products', '/products', 'product', {
  needs: 'products.edit',
  fields: { ...stockedProduct, ...productOptions, sku: productCode }, required: ['name', 'category_id', 'photos'],
  updateFields: { ...productDetails, ...productOptions, sku: productCode },
  listParameters: [query('search'), query('category_id', id), query('supplier_id', id), location],
  onDelete: { failures: [404, 409], description: '409 PRODUCT_IN_USE while a site has pieces of it, an order for it is open, a transfer with it is not finished or a record with it waits to be reviewed; message says where and how many.' },
});
add('Products', '/products/next-sku', 'get', 'Preview the next free product code');
add('Products', '/products/read-photos', 'post', 'Read what is printed on a box from its photos', {
  needs: 'products.edit',
  description: 'Send the front, the back or both. Saves neither the photos nor the answer. What is not readable is null. 503 with AI_NOT_CONFIGURED, AI_LIMIT, AI_TIMEOUT or AI_UNAVAILABLE: fill in the form by hand.',
  requestBody: body(object({ front: photo.properties.image, back: photo.properties.image })),
  failures: [400, 413, 503],
});
add('Products', '/products/{id}/photos/{side}', 'get', 'Get a photo of a product', {
  description: 'Answers 304 when If-None-Match holds the ETag of the last answer.',
  parameters: [query('size', choice('thumb'))], failures: [404],
  response: { description: 'The photo.', content: { 'image/jpeg': { schema: binary } } },
});
add('Products', '/products/{id}/barcodes/{barcodeId}/pack-size', 'put', 'Say how many are inside a pack', {
  needs: 'stock.move',
  description: 'Without products.edit only while nobody has said it yet, and an admin gets a review (pack_size): after that 409 PACK_SIZE_SET.',
  requestBody: body(object({ pack_size: { ...packSize, nullable: false }, once: { ...text, pattern: '^[\\w-]{16,64}$', description: 'With who: a new value for each request.' }, who }, ['pack_size'])), failures: [400, 404, 409],
});
add('Products', '/products/{id}/stock', 'get', 'Get stock for a product');
add('Products', '/products/{id}/history', 'get', 'Get stock movement history for a product', { parameters: [location] });
add('Batches', '/batches', 'get', 'List batches', { parameters: [location], description: 'expiry_date is null for pieces nobody has entered a date for yet; without pieces such a batch is left out.' });
add('Batches', '/batches/expiring', 'get', 'List expiring batches', { parameters: [location, days] });
add('Batches', '/batches/expired', 'get', 'List expired batches that still have pieces', { parameters: [location], description: 'left: its pieces that nobody reported yet. Report them with a stock_out record, reason expired, with this batch_id.' });
add('Batches', '/batches/{id}', 'get', 'Get a batch', { failures: [404] });
add('Batches', '/batches/{id}/expiry', 'put', 'Change the date of a batch', {
  needs: 'stock.correct',
  description: 'The only way a batch is changed by hand. A batch without a date can get it for some of its pieces (quantity): they go to the batch with that date, the rest stays. '
    + 'Answers the batch with the date, and in old_labels the ids of the labels on its boxes, which show the date of before. 409 LOT_EXISTS when a batch with a date would be the same lot and '
    + 'date as another one, DATE_CHANGED when its date is not old_expiry_date any more, NOT_ENOUGH when it has fewer pieces, IN_LABELLED_BOX when a part would need pieces of a box with a label.',
  requestBody: body(object({
    expiry_date: date, reason: { ...text, maxLength: 500 }, quantity: { ...id, description: 'Without it: all pieces.' },
    old_expiry_date: { ...date, nullable: true, description: 'The date that was on the screen (expiry in the list), null for none.' },
  }, ['expiry_date', 'reason'])), failures: [400, 404, 409],
});

const dates = [query('date_from', date), query('date_to', date)];
add('Orders', '/orders', 'get', 'List saved stock ins and stock outs, with their lines', {
  parameters: [location, query('order_type', orderType), ...dates],
});
add('Orders', '/orders/{id}', 'get', 'Get an order', { failures: [404] });

const time = { ...text, format: 'date-time' };
const recordId = { ...text, minLength: 16, maxLength: 64, description: 'Made by the device; the same for every retry.' };
const stockItem = object({
  product_id: id, quantity: { ...id, maximum: 100000, description: 'Needed, except for stock in with a label and for a count.' },
  counted: { ...count, maximum: 2147483647, description: 'Count: how many pieces are at the site.' }, as_used: { ...boolean, description: 'Count: when there are fewer than expected, they were used.' }, of_transfer: { ...boolean, description: 'Count by an admin, after 409 TRANSFER_ON_WAY: are the extra pieces those of a transfer that is open (true: the count is closed, the transfer puts them in) or really extra (false)?' }, lot: { ...text, maxLength: 50 },
  batch_id: { ...id, description: 'Stock out: the lot, by its id in the snapshot.' },
  expiry: { ...date, description: 'Stock in: needed for a product that tracks expiry.' },
  code: { ...text, maxLength: 500, description: 'The barcode as scanned. A controlled product cannot be taken out without it.' },
  pack_size: { ...packSize, nullable: false, description: 'With code: how many are inside, kept when nobody has said it yet. An admin gets a review (pack_size) of what staff say, with every other number somebody gave.' },
  chosen: { ...boolean, description: 'With code: several products have this barcode, and somebody chose this one. Needed when it is a controlled product.' },
  label_code: { ...text, example: 'IVX-ABCDEFGHIKMNPQRS', description: 'The box label. Stock in: the whole box, so quantity, lot and expiry come from the label. Stock out: at most what is left in that box.' },
}, ['product_id']);
const deviceRecord = object({
  id: recordId, kind: choice('stock_in', 'stock_out', 'transfer_send', 'transfer_receive', 'count'), location_id: { ...id, description: 'The site it was made at. transfer_receive: the site that receives.' }, made_at: time,
  live: { ...boolean, description: 'true: the person waits for the answer, so a rule that is broken refuses the record. false: made earlier, so what can be saved is saved, and an admin gets a review of the rest.' },
  again: { type: 'array', maxItems: 500, items: text, description: 'Records that may be the same and that somebody saw: their id in twice, in recent of the snapshot, or the id this device gave them. Send an empty list when there are none: without it a live record is not compared.' },
  who, made_as: { ...text, description: 'Whose name the device had when it was made. Used only when Invex does not know the account any more.' }, data: object({
    reason: { ...choice('used', 'damaged', 'expired', 'other'), description: 'Stock out.' }, note: { ...text, maxLength: 500 },
    to_location_id: { ...id, description: 'transfer_send.' }, request_id: { ...id, description: 'transfer_send: the transfer that was asked for.' },
    transfer_id: { ...id, description: 'transfer_receive. Or send_id.' }, send_id: { ...text, description: 'transfer_receive: the id of the record that sent it, when the device does not know its transfer yet.' },
    override_reason: { ...text, maxLength: 500, description: 'transfer_receive: why an admin receives what they had a part in sending, or what nobody knows the sender of.' },
    separate_delivery: { ...object({ reason: { ...text, maxLength: 500 } }, ['reason']), description: 'Stock in, after 409 TRANSFER_ON_WAY: this is not that transfer.' },
    items: { type: 'array', items: stockItem, maxItems: 100, description: 'At least one, except for transfer_receive: what is left out did not arrive.' },
  }, ['items']),
}, ['id', 'kind', 'location_id', 'made_at', 'live', 'data']);
const deviceRecords = (max) => ({
  device_time: { ...time, description: 'The clock of the device while sending.' }, records: { type: 'array', maxItems: max, items: deviceRecord },
});
add('Records from devices', '/sync', 'post', 'Save stock in, stock out, transfer and count records made on this device', {
  needs: 'stock.move',
  description: 'Each record is saved once, however often it is sent, and has at most 100,000 pieces (a count: as many as there can be in stock). Results come in the order of the records: saved, review, held or refused. left_out names the items of a saved record that wait for an admin: [{ item, product_id, code, message }]. Refused with MAYBE_TWICE: the site recorded the same a short time ago; twice says what, who and when. Ask, and send it again with those ids in again when it is another one. A later record like that is held. Refused with TRY_LATER: keep the record, send it again and go on with the next. ID_TAKEN: another record has this id; save it under a new one. 503 TRY_AGAIN: keep them all. Sending and receiving a transfer: with `live`, SAME_PERSON when the same person did both, OWN_REQUEST when they send what they asked for; made earlier, it is held for an admin. The number sent is in the result of the count, never before it. A count (each product once) is compared with the stock at made_at: what was expected is in its result, never before it, and until then staff get no answer that says how many there are. A small difference is corrected, one of more than 5 pieces or 10% waits for an admin (count_difference); 409 COUNT_WAITING while one of that product waits. back names deleted products that are back in Products, because pieces of them arrived.',
  requestBody: body(object({ ...deviceRecords(50), waiting: count }, ['device_time', 'records']), { examples: {
    stockIn: { summary: 'Stock in', value: { device_time: '2026-12-23T01:00:00Z', waiting: 0, records: [{ id: 'example-record-0001', kind: 'stock_in', location_id: 1, made_at: '2026-12-23T01:00:00Z', live: true, data: { items: [{ product_id: 1, quantity: 5, lot: 'LX1', expiry: '2027-12-31' }] } }] } },
    stockOut: { summary: 'Stock out', value: { device_time: '2026-12-23T01:00:00Z', waiting: 0, records: [{ id: 'example-record-0002', kind: 'stock_out', location_id: 1, made_at: '2026-12-23T01:00:00Z', live: true, data: { reason: 'used', items: [{ product_id: 1, quantity: 2 }] } }] } },
    transferSend: { summary: 'Send a transfer', value: { device_time: '2026-12-23T01:00:00Z', waiting: 0, records: [{ id: 'example-record-0003', kind: 'transfer_send', location_id: 1, made_at: '2026-12-23T01:00:00Z', live: true, data: { to_location_id: 2, items: [{ product_id: 1, quantity: 2 }] } }] } },
    transferReceive: { summary: 'Count a transfer that arrived', value: { device_time: '2026-12-23T01:00:00Z', waiting: 0, records: [{ id: 'example-record-0004', kind: 'transfer_receive', location_id: 2, made_at: '2026-12-23T01:00:00Z', live: true, data: { transfer_id: 1, items: [{ product_id: 1, quantity: 2 }] } }] } },
    count: { summary: 'Count', value: { device_time: '2026-12-23T01:00:00Z', waiting: 0, records: [{ id: 'example-record-0005', kind: 'count', location_id: 1, made_at: '2026-12-23T01:00:00Z', live: true, data: { items: [{ product_id: 1, counted: 18 }] } }] } },
  } }),
  failures: [400, 413, 503],
});
add('Records from devices', '/sync/settle', 'post', 'Ask what became of a record that was sent without an answer', {
  description: 'Only about a record of the signed-in person or shared device. saved: true gives the answer that got lost in record, as in the results of POST /sync. saved: false: Invex does not have it, and from now on a request with this id that is still on its way comes too late. Enter it again under a new id.',
  requestBody: body(object({ id: { ...text, description: 'The id the record was sent with.' } }, ['id'])), failures: [400, 503],
});
add('Records from devices', '/sync/snapshot', 'get', 'Get the stock of one site, as a device keeps it', {
  description: 'Answers 304 when If-None-Match holds the ETag of the last answer. counts: what the site counts today; the numbers of those nobody counted yet are null. recent: what the site recorded in the last 12 hours, to see whether something is entered twice.',
  parameters: [location, query('waiting', count)], failures: [400, 404],
});
add('Records from devices', '/sync/handover', 'post', 'Hand over records that can no longer be sent by their maker', {
  description: 'Without from_user_id: with the cookie of a session that was ended. With it: signed in, for another person who used this device. Nothing is applied; an admin decides. A person or device that Invex does not know (after a backup was put back) needs reviews.decide, else 400 INVALID_PERSON; the records then keep the name in made_as. An ended session can hand over at most 1,000 records, until 14 days after it ended and until a request without more; then 401 SESSION_EXPIRED. Results: id, status, and the code of a refused one.',
  requestBody: body(object({ ...deviceRecords(200), from_user_id: id, from_device_id: { ...id, description: 'Instead of from_user_id: records of a removed shared device.' }, more: { ...boolean, description: 'More requests follow: keep the cookie.' } }, ['device_time', 'records'])),
  failures: [400, 409, 413, 503],
});

add('Scan', '/scan/code', 'post', 'Find the product of a scanned barcode, with its stock at one site', {
  needs: 'stock.move', description: 'Saves nothing. `products` has every product with this barcode, `product` and `barcode` are the first. Also takes the code of a box label, and then answers `label`: how many pieces that box has left. 404 UNKNOWN_CODE when no product has it, 409 LABEL_OTHER_SITE for a box at another site, LABEL_IN_TRANSIT for one that is on its way.',
  requestBody: body(object({ code: { ...text, maxLength: 500 }, location_id: id, for: { ...choice('receive', 'count'), description: 'No quantities in the answer. receive: also takes a box on its way here.' } }, ['code'])), failures: [400, 404, 409],
});
add('Scan', '/scan/photo', 'post', 'Find the product on a photo', {
  needs: 'stock.move',
  description: 'Saves neither the photo nor what was read. match: certainly this one. choose: one to three to pick from. none: scan the barcode or search by name. 503 as for read-photos.',
  requestBody: body(object({ photo: photo.properties.image, location_id: id }, ['photo'])), failures: [400, 413, 503],
});

add('Counts', '/counts/today', 'get', 'List what a site counts today', {
  needs: 'stock.count', parameters: [location], failures: [400],
  description: 'The same products for everybody, chosen once a day (Manila), and those that have to be counted again, until that is done: their count was taken back, more came with a transfer than was sent, or they were counted while a transfer was open whose pieces moved since. done: somebody counted it today. Saving a count is a record: POST /sync with count.',
});
add('Counts', '/counts', 'get', 'List counts, newest first', {
  needs: 'records.view', failures: [400],
  description: 'counted, expected, difference and reported are null for staff while the product is to be counted today.',
  parameters: [location, query('product_id', id), query('status', choice('matched', 'corrected', 'waiting', 'approved', 'refused', 'closed', 'undone')), query('from', date), query('to', date), query('page', id), query('limit', { ...id, maximum: 200, default: 50 })],
});

add('Records', '/records', 'get', 'List every record that moved stock, newest first', {
  needs: 'records.view',
  description: 'count: one that waits for an admin, or was refused, closed or taken back; what a count corrected is a correction or a stock out. by is null when nobody confirmed the record with a PIN: picked_by is then who was chosen. sent_by handed it over for them. not_saved: items of the record that wait for an admin. saved_later: records an admin made of such items; undoing this record leaves them. For a transfer it is always empty: such items are a transfer of their own.',
  parameters: [location, query('kind', recordKind), query('user_id', id), query('from', date), query('to', date), query('page', id), query('limit', { ...id, maximum: 200, default: 50 })],
  failures: [400],
});
add('Records', '/records/{kind}/{id}/undo', 'post', 'Undo a record: pieces that left go back into the lots they came from, pieces that came in leave them', {
  needs: 'records.view',
  description: 'Staff: their own, for 5 minutes. Admins: any, at any time. The super admin gives a reason. The id of a write-off is text: use the one in the list. 409 when something else has used the pieces (ALREADY_USED), they are in another lot since, by their date (LOT_MOVED), or it was undone before; ALREADY_DECIDED for a count that does not wait any more; CANNOT_UNDO for a transfer: an admin takes it back with /transfers/{id}/reverse. back names deleted products that are back in Products, because there are pieces of them again; 409 PRODUCT_NAME_TAKEN or CATEGORY_DELETED when one cannot come back. counts: counts made since that took the record into account and were compared again, as in the answer of /reviews/{id}/decide.',
  requestBody: body(object({ reason: { ...text, maxLength: 500 }, who }), { required: false }),
  failures: [400, 404, 409],
});

const manageDevices = { needs: 'devices.manage' };
add('Shared devices', '/devices', 'get', 'List the shared devices', manageDevices);
add('Shared devices', '/devices', 'post', 'Turn the browser that asks into a shared device', {
  ...manageDevices, status: 201, failures: [400],
  description: 'Ends the session of the admin here and puts the device in its cookie. It belongs to one site and stays signed in until it is removed.',
  requestBody: body(object({ name: { ...text, maxLength: 60, example: 'Front desk iPad' }, location_id: id }, ['name', 'location_id'])),
});
add('Shared devices', '/devices/{id}/confirm', 'post', 'After a restore: this shared device is still in use', {
  ...manageDevices, failures: [404], description: 'A restored database lets no shared device read or send anything until it is confirmed (unconfirmed in the list). Its records wait on it meanwhile.',
});
add('Shared devices', '/devices/{id}', 'delete', 'Remove a shared device', { ...manageDevices, failures: [404] });

add('Reviews', '/reviews', 'get', 'List things an admin has to look at', {
  description: 'Staff get only those of their own records. comes_back, for a held record that waits: the names of deleted products that are back in Products once it is applied, because there are pieces of them. After that they are in details.back. count_assumed, for a write-off that waits: a count since then left these pieces out, so refusing it compares that count again. details.week, for admins, of a count_difference: how far the counts of the last 7 days were off together, when that is why it waits or adds to it. details.transfers, for admins, of a count_difference: it found more than expected while these had pieces to come here or back here, [{ id, from, to, sent_at, pieces }]; such a count always waits. counted_twice, for admins only: staff took a count of this product back, and somebody counted it again, or nobody did by the end of the next day (then without counted). details.twice, also of a count_difference: [{ count_id, counted, expected, difference, made_at, taken_back_at, counted_by, device }].',
  parameters: [location, query('user_id', id), query('device_id', id), query('status', choice('waiting', 'approved', 'refused', 'checked', 'undone')),
    query('kind', choice('short', 'expired_lot', 'lot_changed', 'clock', 'person', 'no_barcode', 'other_product', 'pack_size', 'label_used', 'write_off', 'held', 'transfer_difference', 'separate_delivery', 'count_difference', 'count_changed', 'counted_twice')), ...pagination],
});
add('Reviews', '/reviews/count', 'get', 'Count what waits');
add('Reviews', '/reviews/refuse-held', 'post', 'Refuse all held records of one person or one device', {
  needs: 'reviews.decide', description: 'Give user_id or device_id. Newer ones than review up_to stay. Answers how many: { refused }.',
  requestBody: body(object({ user_id: id, device_id: id, up_to: id, note: { ...text, maxLength: 500 } }, ['up_to', 'note'])), failures: [400],
});
add('Reviews', '/reviews/{id}/decide', 'post', 'Decide a review', {
  needs: 'reviews.decide',
  description: 'write_off: approve or refuse. count_difference: approve (corrects the stock by the difference; 409 NOT_ENOUGH when fewer are left) or refuse (its number is not used; an earlier count can be compared again), or, when it has details.transfers, transfer: the extra pieces are those of that transfer, which puts them in the stock itself, before or after; the count is closed. held: apply or refuse (with a note). separate_delivery: accept or refuse (undoes the stock in). After refusing one of these, result.counts: [{ count_id, product_id, name, status, counted, expected, difference, taken_back }], counts made since that took it into account and were compared again; status is what they are now: corrected or approved (the stock was changed with them), waiting (for an admin) or matched. taken_back: what a count that waits now had corrected; the stock is without that until an admin decides. Every other kind: checked. pack_size: with another number when the one staff gave is wrong; 409 BARCODE_GONE when the barcode is no longer on the product. 409 ALREADY_DECIDED when somebody else was first: the message says who, and what they decided. Applying saves what can be saved; the rest waits in a new review and is in result.left_out. 409 with left_out when nothing can be saved. result.back names deleted products that are back in Products, because there are pieces of them now, here or on their way; an item stays held with PRODUCT_NAME_TAKEN when another product has the name now, and with CATEGORY_DELETED when its category was deleted too.',
  requestBody: body(object({ action: choice('approve', 'refuse', 'apply', 'accept', 'checked', 'transfer'), note: { ...text, maxLength: 500 }, items: { type: 'array', maxItems: 100, items: object({ item: count, expiry: date }, ['item', 'expiry']), description: 'apply: expiry dates that were missing. item is the place in details.items, from 0.' }, pack_size: { ...packSize, nullable: false, description: 'Only for the kind pack_size: how many are inside this barcode.' }, override_reason: { ...text, maxLength: 500, description: 'apply: needed for a transfer that the same person, or nobody known, sent and counted.' }, again: { type: 'array', items: text, description: 'apply: the ids in twice after 409 MAYBE_TWICE, when it is another one all the same.' }, who }, ['action'])),
  failures: [400, 404, 409],
});

const transferStatus = ['requested', 'declined', 'in_transit', 'received', 'short', 'cancelling', 'cancelled', 'reversed'];
const reason = { ...text, maxLength: 500 };
const requestKey = { name: 'Idempotency-Key', in: 'header', schema: { ...text, minLength: 16, maxLength: 64 }, description: 'New for every request. A shared device needs it: the PIN is given for this key.' };
add('Transfers', '/transfers', 'get', 'List transfers between sites, newest first', {
  needs: 'records.view',
  description: 'Sending and receiving are records: POST /sync with transfer_send and transfer_receive. requested, sent and on_the_way are null until the transfer was counted, except for staff of the sending site. sending_handed_by and receipt_handed_by: who handed the record over for sent_by or received_by. actions: what this person may do now. `from` and `to` are days in Manila, both included: when it was sent, or asked for while nothing was sent.',
  parameters: [location, query('from', date), query('to', date), query('status', { ...text, example: 'requested,in_transit', description: `One or more, with commas: ${transferStatus.join(', ')}.` }), query('page', id), query('limit', { ...id, maximum: 200, default: 50 })],
  failures: [400],
});
add('Transfers', '/transfers/count', 'get', 'Count the transfers that wait for this person', { needs: 'records.view', parameters: [location] });
add('Transfers', '/transfers/{id}', 'get', 'Get a transfer with what happened to it', { needs: 'records.view', failures: [400, 404] });
add('Transfers', '/transfers/{id}/sent', 'get', 'Get a transfer with the number sent, before the count', { needs: 'sites.all', failures: [400, 404] });
add('Transfers', '/transfers/request', 'post', 'Ask another site for stock', {
  needs: 'transfers.move', status: 201, failures: [400, 409], parameters: [requestKey],
  description: 'to_location_id: the own site, so only an admin has to say it. Somebody else sends it (OWN_REQUEST).',
  requestBody: body(object({ from_location_id: id, to_location_id: id, note: reason, items: { ...list(object({ product_id: id, quantity: id }, ['product_id', 'quantity'])), maxItems: 100 }, who }, ['from_location_id', 'items'])),
});
const BACK = 'back names deleted products that are back in Products, because there are pieces of them again; 409 PRODUCT_NAME_TAKEN or CATEGORY_DELETED when one cannot come back.';
for (const [step, needs, summary, description, properties = { reason }, required = []] of [
  ['decline', 'transfers.move', 'Decline a request', 'Somebody at the site that was asked. The site that asked gets a notification with the reason.'],
  ['withdraw', 'transfers.move', 'Take a request back', 'Who asked, or an admin: else 403 NOT_YOURS. When an admin does it, the site that asked gets a notification.'],
  ['cancel', 'transfers.manage', 'Cancel a transfer on its way', 'The pieces are back in stock only after confirm-back. The receiving site gets a notification.', { reason }, ['reason']],
  ['confirm-back', 'transfers.move', 'Say that the stock of a cancelled transfer is back', `Somebody at the sending site. ${BACK}`, {}],
  ['resolve', 'transfers.manage', 'Say what became of missing pieces', 'Some products or all; the last one closes the transfer. found: at the receiving site. returned: at the sending site. ' + BACK,
    { items: list(object({ product_id: id, outcome: choice('found', 'returned', 'lost') }, ['product_id', 'outcome'])) }, ['items']],
  ['reverse', 'transfers.manage', 'Take a received transfer back', 'What arrived goes back to the lots it came from. Answers the new transfer. 409 COUNT_WAITING while a count of its pieces waits for an admin, ALREADY_USED when some of it was used, LOT_MOVED when it is in another lot since, by its date. ' + BACK, { reason }, ['reason']],
]) {
  add('Transfers', `/transfers/{id}/${step}`, 'post', summary, { needs, description, failures: [400, 404, 409], requestBody: body(object({ ...properties, who }, required), { required: required.length > 0 }) });
}

add('Adjustments', '/adjustments', 'get', 'List stock corrections', {
  parameters: [location, query('product_id', id), query('adjustment_type', choice('INCREASE', 'DECREASE', 'TRANSFER'))],
});
add('Adjustments', '/adjustments/{id}', 'get', 'Get a stock correction', { failures: [404] });

const username = { ...text, description: 'Without @, saved in one spelling (Unicode NFC) with no spaces around it. One that looks like another is refused. Older accounts keep theirs until it is changed.' };
const account = {
  username, full_name: text, email, password: newPassword, role: choice('staff', 'admin'), location_id: { ...id, nullable: true },
};
const accounts = {
  needs: 'users.staff',
  description: 'Staff need location_id. The email is required when Supabase checks the passwords. Admin accounts, and changing a role, need users.admins. The super admin role cannot be given here.',
};
add('Accounts', '/users', 'get', 'List the accounts I may manage', accounts);
add('Accounts', '/users/{id}', 'get', 'Get an account', { ...accounts, failures: [404] });
add('Accounts', '/users', 'post', 'Create an account', {
  ...accounts, status: 201, failures: [400, 409, 503],
  requestBody: body(object(account, ['username', 'full_name', 'password'])),
});
add('Accounts', '/users/{id}', 'put', 'Update, disable or enable an account', {
  ...accounts, failures: [400, 404, 409, 503],
  description: `${accounts.description} Only what is sent changes. A new password signs the person out everywhere and ends the wait after wrong tries. When staff become admin their PIN is removed.`, requestBody: body(object({ ...account, disabled: boolean })),
});
add('Accounts', '/users/{id}/pin', 'put', 'Set or remove the PIN of an account', {
  ...accounts, failures: [400, 404], requestBody: body(object({ pin: { ...pin, nullable: true } }, ['pin'])),
});
add('Accounts', '/users/{id}/pin/unlock', 'post', 'Open a PIN that is locked after wrong tries', { ...accounts, failures: [404] });
add('Accounts', '/users/{id}/sessions', 'get', 'List the devices an account is signed in on', { ...accounts, ...devices, failures: [404] });
add('Accounts', '/users/{id}/sessions', 'delete', 'Sign an account out everywhere', { ...accounts, failures: [404] });
add('Accounts', '/users/{id}/sessions/{sessionId}', 'delete', 'Sign an account out on one device', { ...accounts, failures: [404] });

add('Reports', '/reports/dashboard', 'get', 'Get dashboard data', {
  description: 'For who works at every site, a transfer that nobody counted yet has no quantity_change in recentActivity but its status, in uncounted, and charts.stockMovementSeries leaves it out until the count.',
  parameters: [location, days],
});
add('Reports', '/reports/low-stock', 'get', 'List low-stock products', { parameters: [location] });
add('Reports', '/reports/expiring', 'get', 'Get the expiring batches report', { needs: 'analytics.view', parameters: [location, days] });
add('Reports', '/reports/stock-summary', 'get', 'Get the stock summary', { needs: 'analytics.view' });
add('Reports', '/reports/movement-log', 'get', 'List stock movements', { needs: 'analytics.view', parameters: [location, ...pagination] });
add('Reports', '/reports/site-comparison', 'get', 'Compare the sites: pieces, counts and transfers', {
  description: 'Pieces received, used, taken out for another reason and written off (damaged, expired, and lost on the way from the site). counts, and how many of them matched. transfers: received from or at the site, so each is at two sites; transfers_short: with fewer pieces than were sent, whatever became of those.',
  needs: 'analytics.view', failures: [400], parameters: [query('days', { type: 'integer', enum: [7, 30, 90], default: 30 })],
});
add('Reports', '/reports/write-offs', 'get', 'Get the pieces lost per month, site and reason', {
  needs: 'analytics.view', parameters: [location, query('months', { ...id, maximum: 24, default: 12 })], failures: [400],
  description: 'damaged and expired in the month they left the stock; lost: on the way to another site, at the site that sent them, in the month an admin said so.',
});
add('Reports', '/dashboard/urgent-batches', 'get', 'List urgent batches for the dashboard', { parameters: [days] });

add('Forecast', '/forecast', 'get', 'Get stock run-out and reorder estimates', {
  needs: 'analytics.view', parameters: forecastQuery, failures: [400, 503],
  description: 'days_left, runs_out_on and suggested_reorder count from usable: on_hand without the expired pieces.',
});
add('Forecast', '/forecast/summary', 'get', 'Get a saved forecast summary', { needs: 'analytics.view', parameters: forecastQuery, failures: [400, 503] });
add('Forecast', '/forecast/summary', 'post', 'Generate a forecast summary', {
  needs: 'analytics.view',
  requestBody: body(object({ location_id: id, horizon }), { required: false }), failures: [400, 429, 503],
});

add('Import and export', '/import/products', 'post', 'Upload a CSV or Excel file for preview', {
  needs: 'products.edit', requestBody: {
    required: true,
    content: { 'multipart/form-data': { schema: object({ file: binary }, ['file']) } },
  },
  failures: [400],
  description: 'Saves nothing. data has the rows as read, each with its row in the file, its errors and its product: { id, name, strength, unit_of_measure, stock: { <site id>: pieces } } when Invex has it (its pieces are added to that), or null when it is a new one; unknown names the columns that are not read; note says when a CSV file was not UTF-8 or UTF-16, so its letters are a guess; warnings are to be looked at before saving, also when the name of a row is spelled in another way than that of the product it is added to; file is sent back with the commit. Dates are YYYY-MM-DD or date cells of Excel. The first row holds the column names; of an Excel file only the first sheet is read. 400 when two columns have the same name. At most 2000 rows, here and in the commit.',
});
add('Import and export', '/import/products/commit', 'post', 'Commit the reviewed product import rows', {
  needs: 'products.edit', status: 201, failures: [400, 409],
  description: 'All rows or none. 400: errors has the position of each row that needs a change. A row goes to the product with the same name and strength, however they are spelled; when it can be several it is one of the errors. 409 CHECK_ROWS: warnings has what a person has to look at; send all of them back in checked to import it as it is. The levels are those of the site of the row. The pieces come in as one delivery for each site, with the note Import, in records: [{ kind, id, reference_no, location_id, items }]; undoing it takes them off the stock again.',
  requestBody: body(object({
    rows: list(object({ ...stockedProduct, ...siteLevels }, ['name', 'location_id', 'category_id', 'unit_price'])),
    file: { ...text, description: 'From the upload: tells when the same file was imported before.' }, checked: list(text),
  }, ['rows'])),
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
    ...(path === 'forecast' && { needs: 'analytics.view' }),
    parameters: [query('format', { ...choice('csv', 'xlsx'), default: 'csv' }), ...(path === 'forecast' ? forecastQuery : [location])],
    response: download,
  });
}

add('Import and export', '/export/records', 'get', 'Export stock in, stock out, write-offs, corrections and counts that wait', {
  needs: 'records.view', failures: [400], response: download,
  description: 'One row per item and lot, newest record first. `from` and `to` are days in Manila, both included. More than 20,000 records: 400 TOO_MANY_ROWS.',
  parameters: [
    query('format', { ...choice('csv', 'xlsx'), default: 'csv' }), query('kind', choice('in', 'out', 'write_off', 'correction', 'count')),
    query('from', date), query('to', date), location, query('user_id', id),
  ],
});
add('Import and export', '/export/transfers', 'get', 'Export transfers', {
  needs: 'records.view', failures: [400], response: download,
  description: 'One row per item and lot, newest transfer first, with the filters of GET /transfers. While the receiving site has not counted, only who works at the sending site gets the numbers and lots; for the others these cells are empty. More than 5,000 transfers: 400 TOO_MANY_ROWS.',
  parameters: [query('format', { ...choice('csv', 'xlsx'), default: 'csv' }), query('from', date), query('to', date), location, query('status', { type: 'string', example: 'in_transit,short', description: 'One or more, with commas.' })],
});

const pdf = { description: 'A4.', content: { 'application/pdf': { schema: binary } } };
add('Restock', '/restock', 'get', 'List what is low, how much to order and what is ordered already', {
  needs: 'records.view', parameters: [location],
  description: 'On the list: fill_level above 0 and what can still be used at or below low_level. state: to_order, ordered (until its expected date) or late; received of ordered pieces arrived. orders: every open order, also of items that are not low.',
});
add('Restock', '/restock.pdf', 'get', 'The same list on paper', { needs: 'records.view', parameters: [location], response: pdf });
add('Restock', '/restock/ordered', 'post', 'Say that an item on the list was ordered', {
  needs: 'restock.order', status: 201, failures: [400, 409],
  description: '409 ALREADY_ORDERED when somebody was first, NOT_ON_LIST when it is not low any more.',
  requestBody: body(object({ product_id: id, location_id: id, quantity: id, expected_date: date }, ['product_id', 'location_id', 'quantity', 'expected_date'])),
});
add('Restock', '/restock/orders/{id}/cancel', 'post', 'Close an order: it, or the rest of it, will not come', {
  needs: 'restock.order', failures: [404, 409],
  description: 'Without this an order is open until all of it arrived, or until 14 days after its expected date.',
});
add('Restock', '/restock/suggestions', 'get', 'Suggest levels from what was used in the last 28 days', {
  needs: 'products.edit', parameters: [location],
  description: 'Use per day counts from the first stock in or out at the site, at most 28 days. waiting: used for less than 14 days, with ready_on, the day a suggestion can be made.',
});
add('Restock', '/restock/levels', 'post', 'Set the levels of one product at one site', {
  needs: 'products.edit', failures: [400, 404],
  requestBody: body(object({ product_id: id, location_id: id, ...siteLevels }, ['product_id', 'location_id', 'low_level', 'fill_level'])),
});

add('Box labels', '/labels', 'post', 'Make labels for boxes, each with its own code', {
  needs: 'products.edit', status: 201, failures: [400, 404, 409],
  description: 'Nothing is in stock until a box is scanned at stock in. With in_stock the boxes are there already: they get the lot and date of that lot, the stock stays as it is, and 409 NOT_ENOUGH says how many of its pieces have no label yet (left). Records from devices name a box with label_code.',
  requestBody: body(object({
    product_id: id, count: { ...id, maximum: 100 }, pieces: { ...id, maximum: 100000, description: 'In each box.' }, lot: upTo(50), expiry: { ...date, nullable: true },
    in_stock: object({ location_id: id, batch_id: { ...id, nullable: true, description: 'The lot. Only a product that does not track expiry can be in none.' } }, ['location_id']),
  }, ['product_id', 'count', 'pieces'])),
});
add('Box labels', '/labels', 'get', 'List the newest 500 labels of a product', { needs: 'products.edit', parameters: [query('product_id', id, true)], failures: [400] });
add('Box labels', '/labels.pdf', 'get', 'Get labels as stickers of 70 × 37 mm, 24 on a page', {
  needs: 'products.edit', parameters: [query('ids', { ...text, example: '1,2,3' }, true)], failures: [400, 404], response: pdf,
});
add('Box labels', '/labels/{id}/void', 'post', 'Cancel a label; the stock stays as it is', { needs: 'products.edit', failures: [404, 409] });

add('Push', '/push/key', 'get', 'Get the public key to subscribe with; null when push is off');
add('Push', '/push/subscribe', 'post', 'Send notifications to this browser while this session is open', {
  description: 'The body is what PushSubscription.toJSON() gives. Not on a shared device: it belongs to nobody.', failures: [400, 503],
  requestBody: body(object({ endpoint: { ...text, maxLength: 1000 }, keys: object({ p256dh: text, auth: text }, ['p256dh', 'auth']) }, ['endpoint', 'keys'])),
});
add('Push', '/push/subscribe', 'delete', 'Stop them', { requestBody: body(object({ endpoint: text }, ['endpoint'])) });
add('Push', '/push/test', 'post', 'Send a test message to my own browsers', { failures: [409, 503] });

add('Notifications', '/notifications', 'get', 'List my active notifications');
add('Notifications', '/notifications/{id}/read', 'post', 'Mark a notification as read by me', { failures: [404] });
add('Notifications', '/notifications/read-all', 'post', 'Mark all notifications as read by me');
add('Notifications', '/notifications/scan', 'post', 'Scan inventory for alerts', { needs: 'settings.manage' });

const logDates = [query('start_date', date), query('end_date', date)];
add('Logs', '/activity-logs', 'get', 'Filter activity logs', {
  needs: 'logs.view',
  parameters: [query('user_id', id), query('action'), query('entity_type'), location, query('search'), ...logDates, ...pagination],
});
add('Logs', '/activity-logs/facets', 'get', 'List available activity log filters', { needs: 'logs.view' });
add('Logs', '/audit-logs', 'get', 'Filter database audit records', {
  needs: 'logs.view', failures: [400],
  parameters: [query('table_name'), query('action', choice('INSERT', 'UPDATE', 'DELETE')), query('changed_by', count), ...logDates, ...pagination],
});

add('System', '/system/health', 'get', 'How the server is doing', {
  needs: 'system.view', description: 'Blocks with a status each: ok, check, or failed when that block could not be read.',
});
add('System', '/system/backup', 'post', 'Back up now', {
  needs: 'system.view', status: 202, failures: [409], description: 'Answers at once; /system/health says how it goes.',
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
