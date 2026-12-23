// The kinds of record a device can send (POST /api/sync). A kind is registered once, here:
//   capability  who may make one (backend/src/utils/capabilities.js)
//   validate(data)  picks the known fields out of what was sent, or throws a 400
//   apply(client, { user, record, mode, now, approver })  saves it inside the caller's transaction
//     user      who made it: { id, device? }; id is null for a shared device that does not know who
//     record    { id, kind, location_id, made_at (Date), data (what validate returned) }
//     mode      'live': the person is looking at the screen, so throw an HttpError (with a code) for anything wrong.
//               'later': it already happened, so do what can be done and ask for reviews; throw only if nothing can be.
//     approver  the id of the admin whose save this is, or null: their write-offs need no second look
//     returns   { result: { id, items }, order: { id, reference_no } or null, log?: the activity log's action for it,
//                 reviews: [{ kind, product_id, batch_id, quantity, reason, details }] }
// syncService decides everything else: who, where, once, held, the clock.
const kinds = new Map();
const register = (kind, handler) => kinds.set(kind, handler);

register('stock_out', require('./stockOut'));
register('stock_in', require('./stockIn'));

module.exports = { register, find: (kind) => kinds.get(kind) };
