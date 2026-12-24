// What the actions of the activity log and of Data changes are called on the screen. A new action needs a line here
// (database/tests/system.test.js).
const NAMES = {
  LOGIN: 'Signed in', LOGOUT: 'Signed out', END_SESSION: 'Signed a device out', CHANGE_PASSWORD: 'Changed their password',
  CREATE_USER: 'Added a person', UPDATE_USER: 'Changed a person', SET_PIN: 'Set a PIN', PIN_WRONG: 'Wrong PIN', PIN_LOCKED: 'PIN locked', UNLOCK_PIN: 'Unlocked a PIN',
  SHARE_DEVICE: 'Shared a device', REMOVE_DEVICE: 'Removed a shared device', CONFIRM_DEVICE: 'Confirmed a shared device',
  CREATE_PRODUCT: 'Added a product', UPDATE_PRODUCT: 'Changed a product', DELETE_PRODUCT: 'Deleted a product', RESTORE_PRODUCT: 'Put a product back',
  IMPORT_PRODUCTS: 'Imported products', SET_PACK_SIZE: 'Set a pack size',
  CREATE_CATEGORY: 'Added a category', UPDATE_CATEGORY: 'Changed a category', DELETE_CATEGORY: 'Deleted a category',
  CREATE_SUPPLIER: 'Added a supplier', UPDATE_SUPPLIER: 'Changed a supplier', DELETE_SUPPLIER: 'Deleted a supplier',
  CREATE_LOCATION: 'Added a site', UPDATE_LOCATION: 'Changed a site', DELETE_LOCATION: 'Deleted a site',
  CREATE_BATCH: 'Added a lot', UPDATE_BATCH: 'Changed a lot', DELETE_BATCH: 'Deleted a lot', CHANGE_LOT_DATE: 'Changed the date of a lot',
  CREATE_IN_ORDER: 'Recorded stock in', CREATE_OUT_ORDER: 'Recorded stock out', COUNT: 'Counted stock',
  REQUEST_TRANSFER: 'Asked for a transfer', DECLINE_TRANSFER: 'Declined a transfer request', WITHDRAW_TRANSFER: 'Withdrew a transfer request',
  SEND_TRANSFER: 'Sent a transfer', RECEIVE_TRANSFER: 'Received a transfer', CANCEL_TRANSFER: 'Cancelled a transfer',
  CONFIRM_TRANSFER_BACK: 'Took a cancelled transfer back', RESOLVE_TRANSFER: 'Decided about missing pieces', REVERSE_TRANSFER: 'Reversed a transfer',
  STOCK_INCREASE: 'Corrected stock up', STOCK_DECREASE: 'Corrected stock down', STOCK_TRANSFER: 'Transferred stock',
  UNDO_RECORD: 'Undid a record', DECIDE_REVIEW: 'Decided a review', REFUSE_HELD: 'Refused waiting records',
  UPDATE_LEVELS: 'Changed low and full levels', RESTOCK_ORDERED: 'Marked as ordered', RESTOCK_CANCELLED: 'Cancelled an order',
  CREATE_LABELS: 'Printed box labels', VOID_LABEL: 'Cancelled a box label',
  ASK: 'Asked Invex', ASK_WRONG: 'Reported a wrong answer', FORECAST_SUMMARY: 'Made a forecast summary', BACKUP_NOW: 'Started a backup',
  // Written by earlier versions.
  REGISTER: 'Made an account', DELETE_USER: 'Deleted a person', SECURITY_VIOLATION: 'Security warning',
  UPDATE_ORDER: 'Changed a record', DELETE_ORDER: 'Deleted a record', CREATE_TRANSFER_ORDER: 'Transferred stock', TRANSFER: 'Transferred stock', DELETE_TRANSFER: 'Deleted a transfer',
  STOCK_ADJUSTMENT: 'Corrected stock', ADJUST_STOCK_BATCH: 'Corrected a lot', DELETE_ADJUSTMENT: 'Deleted a correction',
  CREATE_REASON_CODE: 'Added a reason', DELETE_REASON_CODE: 'Deleted a reason',
  IMPORT_STOCK: 'Imported stock', EXPORT_PRODUCTS: 'Exported products',
  // Data changes: what happened to a row.
  INSERT: 'Added', UPDATE: 'Changed', DELETE: 'Deleted',
};

// The tables in Data changes: those with the trigger fn_audit_row.
const TABLES = {
  products: 'Products', product_barcodes: 'Barcodes', product_stock: 'Stock', orders: 'Stock in and out', stock_adjustments: 'Corrections',
  stock_reviews: 'Reviews', transfers: 'Transfers', transfer_items: 'Transfer items', counts: 'Counts', users: 'People',
};

/** The name of an action. One that has none yet is written out: 'SOMETHING_NEW' is 'Something new'. */
const nameOf = (action) => (Object.hasOwn(NAMES, action) ? NAMES[action] : action.charAt(0) + action.slice(1).replace(/_/g, ' ').toLowerCase());

module.exports = { NAMES, TABLES, nameOf };
