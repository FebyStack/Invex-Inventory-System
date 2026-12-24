// The kinds of record a device can send (POST /api/sync). A kind is registered once, here:
//   capability  who may make one (backend/src/utils/capabilities.js)
//   fields      what its data may have, for a record that is held (./fields)
//   validate(data)  picks the known fields out of what was sent, or throws a 400
//   apply(client, { user, who, record, mode, now, approver, override_reason, sent_by })  saves it inside the caller's transaction
//     user      who made it: { id, device? }; id is null for a shared device that does not know who
//     who       whose rights count: the same person, or the admin who applies a held record
//     record    { id, kind, location_id, made_at (Date), data (what validate returned) }
//     mode      'live': the person is looking at the screen, so throw an HttpError (with a code) for anything wrong.
//               'later': it already happened, so do what can be done and ask for reviews; throw only if nothing can be.
//     approver  the id of the admin whose save this is, or null: their write-offs need no second look
//     override_reason  why the admin who applies a held record lets one person send and receive
//     sent_by   who handed a held record over for `user`: { id }, null when nobody knows; or nothing
//     returns   { result: { id, items, undo? }, order: { id, reference_no } or null, or transfer: { id }, log?: the activity log's action for it,
//                 reviews: [{ kind, product_id, batch_id, quantity, reason, details }] }
// syncService decides everything else: who, where, once, held, the clock.
const kinds = new Map();
const register = (kind, handler) => kinds.set(kind, handler);

register('stock_out', require('./stockOut'));
register('stock_in', require('./stockIn'));
register('transfer_send', require('./transferSend'));
register('transfer_receive', require('./transferReceive'));
register('count', require('./count'));

module.exports = { register, find: (kind) => kinds.get(kind) };
