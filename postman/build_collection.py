"""Generate postman/Invex_Collection.json: the Invex API in run order, with status checks.

Run: python3 postman/build_collection.py
The collection creates its own test data (ids saved as environment variables), deletes it at the end and disables the
accounts it made. Credentials come from the Postman environment (superAdminUsername, superAdminPassword,
adminPassword, staffPassword, staffPasswordNew), never from this file.
Most requests are sent by the admin it creates: the super admin looks after sites and accounts but moves no stock.
"""
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
ITEMS = []                                   # (folder, item)


def req(folder, name, method, path, status, body=None, token='adminToken', save=None, script='', form=None,
        query=None):
    """One request. `status` may be an int or a list of acceptable codes. `save` maps env var -> JS expression."""
    codes = status if isinstance(status, list) else [status]
    test = [f"pm.test('status {'/'.join(map(str, codes))}', () => pm.expect(pm.response.code).to.be.oneOf({codes}));"]
    for var, expr in (save or {}).items():
        test.append(f"if ({codes}.includes(pm.response.code)) pm.environment.set('{var}', String({expr}));")
    if script:
        test.append(script)
    raw = '{{baseUrl}}' + path + (('?' + '&'.join(f'{k}={v}' for k, v in query.items())) if query else '')
    r = {'method': method, 'header': [], 'url': raw}
    if token:
        r['auth'] = {'type': 'bearer', 'bearer': [{'key': 'token', 'value': '{{' + token + '}}', 'type': 'string'}]}
    else:
        r['auth'] = {'type': 'noauth'}
    if body is not None:
        r['header'].append({'key': 'Content-Type', 'value': 'application/json'})
        r['body'] = {'mode': 'raw', 'raw': body if isinstance(body, str) else json.dumps(body, indent=2),
                     'options': {'raw': {'language': 'json'}}}
    if form:
        r['body'] = {'mode': 'formdata', 'formdata': form}
    ITEMS.append((folder, {'name': name, 'request': r,
                           'event': [{'listen': 'test', 'script': {'type': 'text/javascript', 'exec': test}}]}))


J = 'pm.response.json()'
RUN = '{{run}}'

BOSS = 'superAdminToken'

# A real picture, 16 x 16 pixels: products need a photo of the front and the back.
JPEG = (
    '/9j/4AAQSkZJRgABAQAASABIAAD/wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgED'
    'AwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVW'
    'V1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo'
    '6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdh'
    'cRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaH'
    'iImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwAbGxsbGxsvGxsv'
    'Qi8vL0JZQkJCQllwWVlZWVlwiHBwcHBwcIiIiIiIiIiIo6Ojo6Ojvr6+vr7V1dXV1dXV1dXV/9sAQwEhIyM2MjZdMjJd35d8l9/f39/f39/f'
    '39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f/90ABAAB/9oADAMBAAIRAxEAPwDTZiDQrEmhlJNCqQakZ//Z')
PHOTO = {'image': JPEG, 'thumb': JPEG}


def levels(low, fill):
    return [{'location_id': '{{locationId}}', 'low_level': low, 'fill_level': fill}]


# ── Auth ──
req('Auth', 'Login (super admin)', 'POST', '/auth/login', 200,
    {'username': '{{superAdminUsername}}', 'password': '{{superAdminPassword}}'}, token=None,
    save={BOSS: f'{J}.token'},
    script="pm.environment.set('run', String(Date.now()).slice(-8)); "
           "['adminPassword', 'staffPassword', 'staffPasswordNew'].forEach(k => { if (!pm.environment.get(k)) "
           "throw new Error('Set ' + k + ' in the Postman environment'); });")
req('Auth', 'Login – wrong password (401)', 'POST', '/auth/login', 401,
    {'username': '{{superAdminUsername}}', 'password': 'not-the-password'}, token=None)
req('Auth', 'Get products – no token (401)', 'GET', '/products', 401, token=None)
req('Auth', 'New access token (200 in the Postman app, which keeps the session cookie; 401 without it)', 'POST',
    '/auth/refresh', [200, 401], token=None)

# ── Sites ──
req('Sites', 'Create site A', 'POST', '/locations', 201, {'name': f'Postman Site A {RUN}', 'code': f'PMA{RUN}'},
    token=BOSS, save={'locationId': f'{J}.data.id'})
req('Sites', 'Create site B', 'POST', '/locations', 201, {'name': f'Postman Site B {RUN}', 'code': f'PMB{RUN}'},
    token=BOSS, save={'locationId2': f'{J}.data.id'})
req('Sites', 'Get all sites', 'GET', '/locations', 200, token=BOSS)
req('Sites', 'Get site by id', 'GET', '/locations/{{locationId}}', 200, token=BOSS)
req('Sites', 'Update site', 'PUT', '/locations/{{locationId}}', 200,
    {'name': f'Postman Site A {RUN} (edited)', 'code': f'PMA{RUN}', 'type': 'storeroom', 'color': '#336699'}, token=BOSS)
req('Sites', 'Site summary', 'GET', '/locations/summary', 200, token=BOSS)
req('Sites', 'Inventory matrix', 'GET', '/locations/inventory-matrix', 200, token=BOSS)

# ── Accounts ──
req('Accounts', 'Create an admin (super admin)', 'POST', '/users', 201,
    {'username': f'pm_admin_{RUN}', 'password': '{{adminPassword}}', 'full_name': 'Postman Admin', 'role': 'admin',
     'email': f'pm_admin_{RUN}@example.test'}, token=BOSS, save={'adminUserId': f'{J}.data.id'})
req('Accounts', 'Create a super admin – refused (403)', 'POST', '/users', 403,
    {'username': f'pm_bad_{RUN}', 'password': '{{adminPassword}}', 'full_name': 'Not Allowed', 'role': 'super_admin'}, token=BOSS)
req('Accounts', 'Login (admin)', 'POST', '/auth/login', 200,
    {'username': f'pm_admin_{RUN}', 'password': '{{adminPassword}}'}, token=None, save={'adminToken': f'{J}.token'})
req('Accounts', 'Create a staff account (admin)', 'POST', '/users', 201,
    {'username': f'pm_staff_{RUN}', 'password': '{{staffPassword}}', 'full_name': 'Postman Staff',
     'email': f'pm_staff_{RUN}@example.test', 'location_id': '{{locationId}}'}, save={'staffUserId': f'{J}.data.id'})
req('Accounts', 'Create an admin – admin token (403)', 'POST', '/users', 403,
    {'username': f'pm_bad_{RUN}', 'password': '{{adminPassword}}', 'full_name': 'Not Allowed', 'role': 'admin'})
req('Accounts', 'Get all accounts', 'GET', '/users', 200)
req('Accounts', 'Get account by id', 'GET', '/users/{{staffUserId}}', 200)
req('Accounts', 'Update account', 'PUT', '/users/{{staffUserId}}', 200, {'full_name': 'Postman Staff (edited)'})
req('Accounts', 'Login (staff)', 'POST', '/auth/login', 200,
    {'username': f'pm_staff_{RUN}', 'password': '{{staffPassword}}'}, token=None, save={'staffToken': f'{J}.token'})
req('Accounts', 'Get me (staff)', 'GET', '/auth/me', 200, token='staffToken')
req('Accounts', 'Change password (staff)', 'PUT', '/auth/change-password', 200,
    {'current_password': '{{staffPassword}}', 'new_password': '{{staffPasswordNew}}'}, token='staffToken')
req('Accounts', 'My signed-in devices', 'GET', '/auth/sessions', 200, token='staffToken')
req('Accounts', 'Signed-in devices of an account', 'GET', '/users/{{staffUserId}}/sessions', 200)
req('Accounts', 'Get accounts – staff token (403)', 'GET', '/users', 403, token='staffToken')
req('Accounts', 'Another site – staff token (403)', 'GET', '/products', 403, token='staffToken',
    query={'location_id': '{{locationId2}}'})

# ── Categories, suppliers, reason codes ──
req('Categories', 'Create category', 'POST', '/categories', 201,
    {'name': f'Postman Category {RUN}', 'description': 'Created by the Postman run', 'color': '#336699'},
    save={'categoryId': f'{J}.data.id'})
req('Categories', 'Get all categories', 'GET', '/categories', 200)
req('Categories', 'Get category by id', 'GET', '/categories/{{categoryId}}', 200)
req('Categories', 'Update category', 'PUT', '/categories/{{categoryId}}', 200,
    {'name': f'Postman Category {RUN} (edited)', 'description': 'Edited', 'color': '#336699'})
req('Suppliers', 'Create supplier', 'POST', '/suppliers', 201,
    {'name': f'Postman Supplier {RUN}', 'contact_person': 'Test Contact', 'phone': '09170000000',
     'email': f'supplier_{RUN}@example.test', 'address_line': '1 Test Street', 'city': 'Dipolog'},
    save={'supplierId': f'{J}.data.id'})
req('Suppliers', 'Get all suppliers', 'GET', '/suppliers', 200)
req('Suppliers', 'Get supplier by id', 'GET', '/suppliers/{{supplierId}}', 200)
req('Suppliers', 'Update supplier', 'PUT', '/suppliers/{{supplierId}}', 200,
    {'name': f'Postman Supplier {RUN} (edited)', 'contact_person': 'Test Contact'})
req('Reason Codes', 'Get all reason codes', 'GET', '/reason-codes', 200, save={'reasonCodeId': f'{J}.data[0].id'})
req('Reason Codes', 'Get reason code by id', 'GET', '/reason-codes/{{reasonCodeId}}', 200)

# ── Products ──
req('Products', 'Next free code', 'GET', '/products/next-sku', 200)
req('Products', 'Create product (gets the next code)', 'POST', '/products', 201,
    {'name': f'Postman Product {RUN}', 'strength': '250 mg', 'form': 'capsule', 'maker': 'Postman Maker',
     'location_id': '{{locationId}}', 'category_id': '{{categoryId}}', 'supplier_id': '{{supplierId}}',
     'unit_price': 25.5, 'levels': levels(5, 10), 'track_expiry': True, 'expiry_date': '2027-06-30', 'initial_quantity': 50,
     'barcodes': [{'code': f'PM-{RUN}'}], 'photos': {'front': PHOTO, 'back': PHOTO}},
    save={'productId': f'{J}.data.id', 'barcodeId': f'{J}.data.barcodes[0].id'})
req('Products', 'Create product – the same name and strength (409)', 'POST', '/products', 409,
    {'name': f'POSTMAN PRODUCT {RUN}', 'strength': '250MG', 'form': 'Capsule', 'maker': 'Postman Maker',
     'category_id': '{{categoryId}}', 'photos': {'front': PHOTO, 'back': PHOTO}},
    script="pm.test('SAME_PRODUCT', () => pm.expect(pm.response.json().code).to.eql('SAME_PRODUCT'));")
TWIN = {'name': f'Postman Product {RUN}', 'strength': '500 mg', 'category_id': '{{categoryId}}', 'photos': {'front': PHOTO, 'back': PHOTO}}
req('Products', 'Create product – with a barcode of another product (409)', 'POST', '/products', 409, {**TWIN, 'barcodes': [{'code': f'PM-{RUN}'}]},
    script="pm.test('BARCODE_TAKEN', () => pm.expect(pm.response.json().code).to.eql('BARCODE_TAKEN'));")
req('Products', 'Create product – both have this barcode', 'POST', '/products', 201, {**TWIN, 'barcodes': [{'code': f'PM-{RUN}', 'shared': True}]},
    save={'twinId': f'{J}.data.id'})
req('Products', 'Delete the second product', 'DELETE', '/products/{{twinId}}', 200)
req('Products', 'Create product – super admin token (403)', 'POST', '/products', 403,
    {'name': 'Should not exist', 'category_id': '{{categoryId}}', 'unit_price': 1}, token=BOSS)
req('Products', 'Create product – staff token (403)', 'POST', '/products', 403,
    {'name': 'Should not exist', 'location_id': '{{locationId}}', 'category_id': '{{categoryId}}', 'unit_price': 1},
    token='staffToken')
req('Products', 'Create product – missing fields (400)', 'POST', '/products', 400, {'name': 'Missing fields'})
req('Products', 'Create product – no photos (400)', 'POST', '/products', 400,
    {'name': f'No photos {RUN}', 'category_id': '{{categoryId}}'},
    script="pm.test('PHOTOS_REQUIRED', () => pm.expect(pm.response.json().code).to.eql('PHOTOS_REQUIRED'));")
req('Products', 'Read photos of a box (503 without a Groq key)', 'POST', '/products/read-photos', [200, 503],
    {'front': JPEG, 'back': JPEG})
req('Products', 'Get all products', 'GET', '/products', 200)
req('Products', 'Get product by id', 'GET', '/products/{{productId}}', 200)
req('Products', 'Find a product by its barcode', 'GET', '/products', 200, query={'search': f'PM-{RUN}'})
req('Products', 'Get the photo of the front', 'GET', '/products/{{productId}}/photos/front', 200)
req('Products', 'Get the small photo of the back', 'GET', '/products/{{productId}}/photos/back', 200, query={'size': 'thumb'})
req('Products', 'Say how many are in the pack – staff token', 'PUT', '/products/{{productId}}/barcodes/{{barcodeId}}/pack-size',
    200, {'pack_size': 10}, token='staffToken')
req('Products', 'Change it – staff token (409)', 'PUT', '/products/{{productId}}/barcodes/{{barcodeId}}/pack-size', 409,
    {'pack_size': 12}, token='staffToken')
req('Products', 'Get product stock', 'GET', '/products/{{productId}}/stock', 200)
req('Products', 'Update product', 'PUT', '/products/{{productId}}', 200,
    {'name': f'Postman Product {RUN} (edited)', 'unit_price': 27.75, 'levels': levels(100000, 100000)})  # puts it on the restock list
req('Products', 'Product history', 'GET', '/products/{{productId}}/history', 200)

# ── Batches ──
req('Batches', 'Get all batches', 'GET', '/batches', 200,
    save={'batchId': f"{J}.data.find((b) => String(b.product_id) === pm.environment.get('productId')).id"})
req('Batches', 'Get expiring batches', 'GET', '/batches/expiring', 200, query={'days': 400})
req('Batches', 'Get batch by id', 'GET', '/batches/{{batchId}}', 200)
req('Batches', 'Change the date of a batch', 'PUT', '/batches/{{batchId}}/expiry', 200,
    {'expiry_date': '2098-06-30', 'reason': 'Read wrong'})
req('Batches', 'Change the date – no reason (400)', 'PUT', '/batches/{{batchId}}/expiry', 400, {'expiry_date': '2098-07-31'})
req('Batches', 'Change the date – somebody changed it meanwhile (409)', 'PUT', '/batches/{{batchId}}/expiry', 409,
    {'expiry_date': '2098-07-31', 'reason': 'Read wrong', 'old_expiry_date': '2027-01-31'})
req('Batches', 'Change the date – staff token (403)', 'PUT', '/batches/{{batchId}}/expiry', 403,
    {'expiry_date': '2098-07-31', 'reason': 'Read wrong'}, token='staffToken')

# ── Stock in and out: records made on a device ──
NOW = '{{$isoTimestamp}}'


def record(kind, data, record_id='{{$guid}}', site='{{locationId}}', **extra):
    """The body of POST /sync with one record."""
    return {'device_time': NOW, 'waiting': 0, 'records': [
        {'id': record_id, 'kind': kind, 'location_id': site, 'made_at': NOW, 'live': True, 'data': data, **extra}]}


def result(status, extra=''):
    return f"pm.test('the record is {status}', () => pm.expect({J}.results[0].status).to.eql('{status}'));{extra}"


ITEM = {'product_id': '{{productId}}', 'quantity': 10, 'lot': f'PML-{RUN}', 'expiry': '2099-01-31'}
req('Stock in and out', 'Stock in', 'POST', '/sync', 200, record('stock_in', {'items': [ITEM]}),
    save={'orderId': f'{J}.results[0].record.id'}, script=result('saved'))
req('Stock in and out', 'Stock out (staff)', 'POST', '/sync', 200, token='staffToken',
    body=record('stock_out', {'reason': 'used', 'items': [{'product_id': '{{productId}}', 'quantity': 2}]}), script=result('saved'))
req('Stock in and out', 'Stock out – more than there is, refused', 'POST', '/sync', 200,
    record('stock_out', {'reason': 'used', 'items': [{'product_id': '{{productId}}', 'quantity': 99999}]}), script=result('refused'))
req('Stock in and out', 'Damaged pieces (staff) wait for an admin', 'POST', '/sync', 200, token='staffToken',
    body=record('stock_out', {'reason': 'damaged', 'note': 'Postman', 'items': [{'product_id': '{{productId}}', 'quantity': 1}]}),
    script=result('review'))
req('Stock in and out', 'Another site – staff token, refused', 'POST', '/sync', 200, token='staffToken',
    body=record('stock_in', {'items': [ITEM]}, site='{{locationId2}}'), script=result('refused'))
req('Stock in and out', 'Was a record without an answer saved? No, and now it never will be', 'POST', '/sync/settle', 200, {'id': '{{$guid}}'},
    token='staffToken', script=f"pm.test('it was not saved', () => pm.expect({J}.saved).to.eql(false));")
req('Stock in and out', 'What a device keeps of one site', 'GET', '/sync/snapshot', 200, token='staffToken')
req('Stock in and out', 'Hand over records – still signed in (409 in the Postman app, 401 without the cookie)', 'POST', '/sync/handover',
    [401, 409], {'device_time': NOW, 'records': []}, token=None)

# ── Scan: nothing is saved ──
req('Scan', 'A barcode', 'POST', '/scan/code', 200, {'code': f'PM-{RUN}'}, token='staffToken')
req('Scan', 'An unknown barcode (404)', 'POST', '/scan/code', 404, {'code': f'UNKNOWN-{RUN}'}, token='staffToken')
req('Scan', 'A photo (503 without a Groq key)', 'POST', '/scan/photo', [200, 503], {'photo': JPEG}, token='staffToken')

# ── Reviews ──
req('Reviews', 'How many wait', 'GET', '/reviews/count', 200)
req('Reviews', 'List waiting write-offs', 'GET', '/reviews', 200, query={'status': 'waiting', 'kind': 'write_off'},
    save={'reviewId': f'{J}.data[0].id'})
req('Reviews', 'List what staff said about how many are inside', 'GET', '/reviews', 200, query={'status': 'waiting', 'kind': 'pack_size'},
    save={'packReviewId': f'{J}.data[0].id'})
req('Reviews', 'Correct how many are inside', 'POST', '/reviews/{{packReviewId}}/decide', 200, {'action': 'checked', 'pack_size': 12})
req('Reviews', 'Decide – staff token (403)', 'POST', '/reviews/{{reviewId}}/decide', 403, {'action': 'approve'}, token='staffToken')
req('Reviews', 'Approve the write-off', 'POST', '/reviews/{{reviewId}}/decide', 200, {'action': 'approve'})
req('Reviews', 'Refuse all held records of one person', 'POST', '/reviews/refuse-held', 200, {'user_id': 1, 'up_to': 1, 'note': 'Entered twice'})
req('Reviews', 'Approve again (409)', 'POST', '/reviews/{{reviewId}}/decide', 409, {'action': 'approve'})

# ── Orders: the saved stock ins and stock outs ──
req('Orders', 'Get all orders', 'GET', '/orders', 200)
req('Orders', 'Get order by id', 'GET', '/orders/{{orderId}}', 200)

# ── Transfers ── (sending and receiving are records)
def pieces(quantity):
    return [{'product_id': '{{productId}}', 'quantity': quantity}]


def state(status):
    return f"pm.test('the transfer is {status}', () => pm.expect({J}.data.status).to.eql('{status}'));"


SENT = f'{J}.results[0].record.id'
req('Transfers', 'Ask for stock', 'POST', '/transfers/request', 201,
    {'from_location_id': '{{locationId}}', 'to_location_id': '{{locationId2}}', 'note': 'Postman request', 'items': pieces(3)},
    save={'transferId': f'{J}.data.id'}, script=state('requested'))
req('Transfers', 'Send what was asked for (staff)', 'POST', '/sync', 200, token='staffToken',
    body=record('transfer_send', {'to_location_id': '{{locationId2}}', 'request_id': '{{transferId}}', 'items': pieces(3)}), script=result('saved'))
req('Transfers', 'Send more than there is, refused', 'POST', '/sync', 200, token='staffToken',
    body=record('transfer_send', {'to_location_id': '{{locationId2}}', 'items': pieces(99999)}), script=result('refused'))
req('Transfers', 'Get all transfers', 'GET', '/transfers', 200)
req('Transfers', 'How many wait for me', 'GET', '/transfers/count', 200, token='staffToken')
req('Transfers', 'Receive two of three', 'POST', '/sync', 200,
    record('transfer_receive', {'transfer_id': '{{transferId}}', 'items': pieces(2)}, site='{{locationId2}}'), script=result('saved'))
req('Transfers', 'Get transfer by id', 'GET', '/transfers/{{transferId}}', 200, script=state('short'))
req('Transfers', 'What became of the missing one – staff token (403)', 'POST', '/transfers/{{transferId}}/resolve', 403,
    {'items': [{'product_id': '{{productId}}', 'outcome': 'found'}]}, token='staffToken')
req('Transfers', 'The missing one was found', 'POST', '/transfers/{{transferId}}/resolve', 200,
    {'items': [{'product_id': '{{productId}}', 'outcome': 'found'}]}, script=state('received'))
req('Transfers', 'Take it back – no reason (400)', 'POST', '/transfers/{{transferId}}/reverse', 400, {})
req('Transfers', 'Take it back', 'POST', '/transfers/{{transferId}}/reverse', 200, {'reason': 'Postman'})
req('Transfers', 'Send again (admin)', 'POST', '/sync', 200,
    record('transfer_send', {'to_location_id': '{{locationId2}}', 'items': pieces(1)}), save={'transferId': SENT}, script=result('saved'))
req('Transfers', 'Receive what I sent myself, refused', 'POST', '/sync', 200,
    record('transfer_receive', {'transfer_id': '{{transferId}}', 'items': pieces(1)}, site='{{locationId2}}'), script=result('refused'))
req('Transfers', 'The number sent, before the count', 'GET', '/transfers/{{transferId}}/sent', 200)
req('Transfers', 'The number sent – staff token (403)', 'GET', '/transfers/{{transferId}}/sent', 403, token='staffToken')
req('Transfers', 'Cancel it', 'POST', '/transfers/{{transferId}}/cancel', 200, {'reason': 'Postman'}, script=state('cancelling'))
req('Transfers', 'It is back (staff)', 'POST', '/transfers/{{transferId}}/confirm-back', 200, {}, token='staffToken', script=state('cancelled'))
req('Transfers', 'Ask and take it back', 'POST', '/transfers/request', 201,
    {'from_location_id': '{{locationId}}', 'to_location_id': '{{locationId2}}', 'items': pieces(1)}, save={'transferId': f'{J}.data.id'})
req('Transfers', 'Take the request back', 'POST', '/transfers/{{transferId}}/withdraw', 200, {}, script=state('cancelled'))
req('Transfers', 'Ask once more', 'POST', '/transfers/request', 201,
    {'from_location_id': '{{locationId}}', 'to_location_id': '{{locationId2}}', 'items': pieces(1)}, save={'transferId': f'{J}.data.id'})
req('Transfers', 'Decline (staff)', 'POST', '/transfers/{{transferId}}/decline', 200, {'reason': 'We need it here'}, token='staffToken',
    script=state('declined'))
req('Transfers', 'Send one that stays there', 'POST', '/sync', 200, token='staffToken',
    body=record('transfer_send', {'to_location_id': '{{locationId2}}', 'items': pieces(1)}), save={'transferId': SENT}, script=result('saved'))
req('Transfers', 'Receive it', 'POST', '/sync', 200,
    record('transfer_receive', {'transfer_id': '{{transferId}}', 'items': pieces(1)}, site='{{locationId2}}'), script=result('saved'))

# ── Counts ── (a count is a record)
def counted(number, site='{{locationId}}'):
    return record('count', {'items': [{'product_id': '{{productId}}', 'counted': number}]}, site=site)


req('Counts', 'What a site counts today', 'GET', '/counts/today', 200, token='staffToken')
req('Counts', 'Another site – staff token (403)', 'GET', '/counts/today', 403, token='staffToken', query={'location_id': '{{locationId2}}'})
req('Counts', 'Far more than Invex has (staff) waits for an admin', 'POST', '/sync', 200, token='staffToken', body=counted(900),
    script=result('review'))
req('Counts', 'Count it while that waits, refused', 'POST', '/sync', 200, counted(1), script=result('refused'))
req('Counts', 'List counts that wait', 'GET', '/reviews', 200, query={'status': 'waiting', 'kind': 'count_difference'},
    save={'reviewId': f'{J}.data[0].id'})
req('Counts', 'Refuse the count', 'POST', '/reviews/{{reviewId}}/decide', 200, {'action': 'refuse', 'note': 'Count again'})
req('Counts', 'A count of an admin corrects at once', 'POST', '/sync', 200, counted(40),
    save={'adjustmentId': f'{J}.results[0].record.undo.id'}, script=result('saved'))
req('Counts', 'A count without a number, refused', 'POST', '/sync', 200, counted(None), script=result('refused'))
req('Counts', 'List counts', 'GET', '/counts', 200, token='staffToken', query={'product_id': '{{productId}}'})
req('Counts', 'Write-off totals', 'GET', '/reports/write-offs', 200, query={'months': 3})
req('Counts', 'Expired lots that still have pieces', 'GET', '/batches/expired', 200)
req('Adjustments', 'Get all adjustments', 'GET', '/adjustments', 200)
req('Adjustments', 'Get adjustment by id', 'GET', '/adjustments/{{adjustmentId}}', 200)
req('Adjustments', 'Change the stock without a count (404)', 'POST', '/adjustments', 404,
    {'product_id': '{{productId}}', 'location_id': '{{locationId}}', 'adjustment_type': 'INCREASE', 'quantity_change': 1})

# ── Records and undo ──
req('Records', 'List records', 'GET', '/records', 200, token='staffToken')
req('Records', 'Undo a record of somebody else – staff token (403)', 'POST', '/records/correction/{{adjustmentId}}/undo', 403, {},
    token='staffToken')
req('Records', 'Undo a correction', 'POST', '/records/correction/{{adjustmentId}}/undo', 200, {})
req('Records', 'Undo it again (409)', 'POST', '/records/correction/{{adjustmentId}}/undo', 409, {})

# ── Restock and labels ──
AT_A = {'product_id': '{{productId}}', 'location_id': '{{locationId}}'}
ORDER = {**AT_A, 'quantity': 5, 'expected_date': '2099-12-31'}
req('Restock and labels', 'Restock list', 'GET', '/restock', 200, token='staffToken')
req('Restock and labels', 'Restock list as a PDF', 'GET', '/restock.pdf', 200, token='staffToken')
req('Restock and labels', 'Mark as ordered – staff token (403)', 'POST', '/restock/ordered', 403, ORDER, token='staffToken')
req('Restock and labels', 'Mark as ordered', 'POST', '/restock/ordered', 201, ORDER, save={'restockOrderId': f'{J}.data.id'})
req('Restock and labels', 'Mark as ordered again (409)', 'POST', '/restock/ordered', 409, ORDER)
req('Restock and labels', 'Cancel the order', 'POST', '/restock/orders/{{restockOrderId}}/cancel', 200, {})
req('Restock and labels', 'Suggested levels', 'GET', '/restock/suggestions', 200)
req('Restock and labels', 'Set the levels, low above full (400)', 'POST', '/restock/levels', 400, {**AT_A, 'low_level': 9, 'fill_level': 5})
req('Restock and labels', 'Make two labels', 'POST', '/labels', 201,
    {'product_id': '{{productId}}', 'count': 2, 'pieces': 30, 'lot': 'PM-LOT', 'expiry': '2099-12-31'}, save={'labelId': f'{J}.data[0].id'})
req('Restock and labels', 'Label boxes in stock without saying which lot (400)', 'POST', '/labels', 400,
    {'product_id': '{{productId}}', 'count': 1, 'pieces': 30, 'in_stock': {'location_id': '{{locationId}}', 'batch_id': None}})
req('Restock and labels', 'Labels of a product', 'GET', '/labels', 200, query={'product_id': '{{productId}}'})
req('Restock and labels', 'Labels as a PDF', 'GET', '/labels.pdf', 200, query={'ids': '{{labelId}}'})
req('Restock and labels', 'Void a label', 'POST', '/labels/{{labelId}}/void', 200, {})
req('Restock and labels', 'Void it again (409)', 'POST', '/labels/{{labelId}}/void', 409, {})
req('Restock and labels', 'Push key', 'GET', '/push/key', 200, token='staffToken')

# ── Shared devices ── (making one would sign the admin out: its session becomes the device's)
req('Shared devices', 'List shared devices', 'GET', '/devices', 200)
req('Shared devices', 'List shared devices – staff token (403)', 'GET', '/devices', 403, token='staffToken')
req('Shared devices', 'Set my PIN – too easy (400)', 'PUT', '/auth/pin', 400, {'pin': '1234'}, token='staffToken')

# ── File import and export ──
req('Import - Export', 'Import products (upload CSV)', 'POST', '/import/products', 200,
    form=[{'key': 'file', 'type': 'file', 'src': 'fixtures/products-import.csv'}],
    script=("if (pm.response.code === 200) { const b = pm.response.json(); const rows = (b.data && (b.data.rows || b.data)) "
            "|| b.rows || []; pm.environment.set('importRows', JSON.stringify(rows.map(r => Object.assign({}, r, "
            "{ name: r.name + ' ' + pm.environment.get('run'), location_id: Number(pm.environment.get('locationId')), "
            "category_id: Number(pm.environment.get('categoryId')) })))); }"))
req('Import - Export', 'Commit imported products', 'POST', '/import/products/commit', [200, 201],
    '{\n  "rows": {{importRows}}\n}')
req('Import - Export', 'Export products', 'GET', '/export/products', 200)
req('Import - Export', 'Export stock report', 'GET', '/export/stock-report', 200)
req('Import - Export', 'Export movement log', 'GET', '/export/movement-log', 200)
req('Import - Export', 'Export records', 'GET', '/export/records', 200, query={'format': 'csv', 'kind': 'in'}, token='staffToken')
req('Import - Export', 'Export records – unknown kind (400)', 'GET', '/export/records', 400, query={'kind': 'transfer'})
req('Import - Export', 'Export transfers', 'GET', '/export/transfers', 200, query={'format': 'csv', 'status': 'in_transit,received'}, token='staffToken')
req('Import - Export', 'Export transfers – unknown status (400)', 'GET', '/export/transfers', 400, query={'status': 'gone'})

# ── Reports and dashboard ──
req('Reports', 'Dashboard data', 'GET', '/reports/dashboard', 200)
req('Reports', 'Low-stock report', 'GET', '/reports/low-stock', 200)
req('Reports', 'Expiring batches report', 'GET', '/reports/expiring', 200, query={'days': 30})
req('Reports', 'Stock summary', 'GET', '/reports/stock-summary', 200)
req('Reports', 'Movement log', 'GET', '/reports/movement-log', 200)
req('Reports', 'Compare the sites', 'GET', '/reports/site-comparison', 200, query={'days': 30})
req('Reports', 'Compare the sites – staff token (403)', 'GET', '/reports/site-comparison', 403, token='staffToken')
req('Reports', 'Urgent batches (dashboard)', 'GET', '/dashboard/urgent-batches', 200)

req('Forecast', 'Stock forecast', 'GET', '/forecast', 200, query={'horizon': 30})
req('Forecast', 'Saved forecast summary', 'GET', '/forecast/summary', 200, query={'horizon': 30})

# ── Notifications and activity log ──
req('Notifications', 'Run notification scan', 'POST', '/notifications/scan', 200, token=BOSS)
req('Notifications', 'Run scan – staff token (403)', 'POST', '/notifications/scan', 403, token='staffToken')
req('Notifications', 'List notifications', 'GET', '/notifications', 200,
    script=("if (pm.response.code === 200) { const b = pm.response.json(); const list = b.data && (b.data.items || "
            "b.data.notifications || b.data); if (Array.isArray(list) && list.length) "
            "pm.environment.set('notificationId', String(list[0].id)); }"))
req('Notifications', 'Mark one read', 'POST', '/notifications/{{notificationId}}/read', 200)
req('Notifications', 'Mark all read', 'POST', '/notifications/read-all', 200)
req('Activity Logs', 'List activity logs', 'GET', '/activity-logs', 200, query={'page': 1, 'limit': 20})
req('Activity Logs', 'Activity log facets', 'GET', '/activity-logs/facets', 200)
req('Activity Logs', 'Audit trail', 'GET', '/audit-logs', 200)
req('Activity Logs', 'Activity logs – staff token (403)', 'GET', '/activity-logs', 403, token='staffToken')

# ── System ──
req('System', 'How the server is doing', 'GET', '/system/health', 200, token=BOSS)
req('System', 'How the server is doing – admin token (403)', 'GET', '/system/health', 403)
req('System', 'Back up now', 'POST', '/system/backup', [202, 409], {}, token=BOSS)
req('System', 'Unlock a PIN', 'POST', '/users/{{staffUserId}}/pin/unlock', 200, {})
req('System', 'I closed the guide', 'POST', '/auth/guide-seen', 200, {}, token='staffToken')

# ── Clean-up (soft deletes; accounts are disabled, never deleted) ──
req('Clean-up', 'Delete product – staff token (403)', 'DELETE', '/products/{{productId}}', 403, token='staffToken')
req('Clean-up', 'Delete product while sites have pieces of it (409)', 'DELETE', '/products/{{productId}}', 409,
    script="pm.test('PRODUCT_IN_USE', () => pm.expect(pm.response.json().code).to.eql('PRODUCT_IN_USE'));")
for site in ('locationId', 'locationId2'):
    req('Clean-up', f"Nothing is left at site {'A' if site == 'locationId' else 'B'}", 'POST', '/sync', 200, counted(0, '{{' + site + '}}'),
        script=result('saved'))
req('Clean-up', 'Delete product', 'DELETE', '/products/{{productId}}', 200)
req('Clean-up', 'Delete supplier', 'DELETE', '/suppliers/{{supplierId}}', 200)
req('Clean-up', 'Delete category (409 while products still use it)', 'DELETE', '/categories/{{categoryId}}', [200, 409])
req('Clean-up', 'Sign an account out everywhere', 'DELETE', '/users/{{staffUserId}}/sessions', 200)
req('Clean-up', 'Get me – signed-out staff token (401)', 'GET', '/auth/me', 401, token='staffToken')
req('Clean-up', 'Disable the staff account', 'PUT', '/users/{{staffUserId}}', 200, {'disabled': True})
req('Clean-up', 'Login – disabled account (403)', 'POST', '/auth/login', 403,
    {'username': f'pm_staff_{RUN}', 'password': '{{staffPasswordNew}}'}, token=None)
req('Clean-up', 'Delete site B (409 while something still belongs to it)', 'DELETE', '/locations/{{locationId2}}', [200, 409],
    token=BOSS)
req('Clean-up', 'Delete site A (409 while something still belongs to it)', 'DELETE', '/locations/{{locationId}}', [200, 409],
    token=BOSS)
req('Clean-up', 'Disable the admin account', 'PUT', '/users/{{adminUserId}}', 200, {'disabled': True}, token=BOSS)
req('Auth', 'Log out', 'POST', '/auth/logout', 200, token=None)

folders = {}
for folder, item in ITEMS:
    folders.setdefault(folder, [])
order = list(folders)
collection = {
    'info': {'name': 'Invex API', 'description': (
        'The Invex API in run order. Set superAdminUsername, superAdminPassword, adminPassword, staffPassword and staffPasswordNew in the '
        'environment (never commit them), run the whole collection on a test copy of the database, and every request checks its status. '
        'Ids created along the way are saved as environment variables and deleted again in Clean-up; the two accounts it makes are disabled.'),
        'schema': 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},
    'item': [{'name': f, 'item': [it for fo, it in ITEMS if fo == f]} for f in order],
}
# keep run order across folders: flatten in the order written, grouping consecutive items
groups, last = [], None
for folder, item in ITEMS:
    if folder != last:
        groups.append({'name': folder, 'item': []})
        last = folder
    groups[-1]['item'].append(item)
collection['item'] = groups
(HERE / 'Invex_Collection.json').write_text(json.dumps(collection, indent=2, ensure_ascii=False) + '\n')
env = {'name': 'Invex Local', 'values': [
    {'key': 'baseUrl', 'value': 'http://localhost:3000/api', 'enabled': True},
    {'key': 'superAdminUsername', 'value': '', 'enabled': True},
    {'key': 'superAdminPassword', 'value': '', 'type': 'secret', 'enabled': True},
    {'key': 'adminPassword', 'value': '', 'type': 'secret', 'enabled': True},
    {'key': 'staffPassword', 'value': '', 'type': 'secret', 'enabled': True},
    {'key': 'staffPasswordNew', 'value': '', 'type': 'secret', 'enabled': True},
    {'key': 'superAdminToken', 'value': '', 'enabled': True},
    {'key': 'adminToken', 'value': '', 'enabled': True},
    {'key': 'staffToken', 'value': '', 'enabled': True}]}
(HERE / 'Invex_Environment.json').write_text(json.dumps(env, indent=2) + '\n')
print('requests:', len(ITEMS))
