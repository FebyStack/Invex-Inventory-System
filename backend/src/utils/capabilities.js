// The one place that knows what each role may do. Routes, controllers and services ask can(); they never test a role
// name. The money views of migration 019 (ask.role) repeat `analytics.view` in SQL: keep the two in step.
const STAFF = 'staff'; // works at one site
const ADMIN = 'admin'; // works at every site
const SUPER_ADMIN = 'super_admin'; // accounts and settings; sees every site, moves no stock

const CAPABILITIES = {
  'stock.move': [STAFF, ADMIN],
  'stock.count': [STAFF, ADMIN], // a small difference is corrected at once, a bigger one of staff waits for an admin
  'stock.correct': [ADMIN], // the expiry date of a lot
  'transfers.move': [STAFF, ADMIN], // ask, send, decline, receive and confirm that it is back, each at their own site
  'transfers.manage': [ADMIN], // cancel, decide about missing pieces, take back, and receive what they sent themselves
  'records.view': [STAFF, ADMIN, SUPER_ADMIN],
  'records.undo.own': [STAFF], // what they made themselves, for five minutes
  'records.undo': [ADMIN, SUPER_ADMIN], // anyone's, at any time
  'reviews.decide': [ADMIN], // their own write-offs need no second look
  'products.edit': [ADMIN],
  'restock.order': [ADMIN], // mark as ordered; everyone sees the list
  'restock.alerts': [STAFF, ADMIN], // gets the hourly restock notification of the sites they see, and the reminders of transfers
  'users.staff': [ADMIN, SUPER_ADMIN],
  'users.admins': [SUPER_ADMIN],
  'settings.manage': [SUPER_ADMIN],
  'system.view': [SUPER_ADMIN], // how the server is doing, and backups
  'devices.manage': [ADMIN, SUPER_ADMIN], // shared iPads
  'sites.all': [ADMIN, SUPER_ADMIN], // without it a request is held to the person's own site; ask everySite()
  'analytics.view': [ADMIN, SUPER_ADMIN],
  'logs.view': [ADMIN, SUPER_ADMIN],
};

// Which capability manages an account of each role. Roles missing here cannot be given or managed through the API:
// scripts/setup-clinic.js makes the one super admin.
const MANAGED_WITH = { [STAFF]: 'users.staff', [ADMIN]: 'users.admins' };

const rolesWith = (capability) => CAPABILITIES[capability] || [];
const can = (role, capability) => rolesWith(capability).includes(role);
const capabilitiesOf = (role) => Object.keys(CAPABILITIES).filter((capability) => can(role, capability));
/** May this person (req.user) work at every site? Never on a shared device: that belongs to one. */
const everySite = (user) => !user.device && can(user.role, 'sites.all');
const canManage = (role, targetRole) => can(role, MANAGED_WITH[targetRole]);

/** Route guard, after authenticate. */
const requireCan = (capability) => {
  if (!CAPABILITIES[capability]) throw new Error(`Unknown capability: ${capability}`);
  return (req, res, next) => {
    if (can(req.user.role, capability)) return next();
    return res.status(403).json({ success: false, code: 'NOT_ALLOWED', message: 'Your account cannot do this. Ask an admin.' });
  };
};

module.exports = { can, everySite, canManage, capabilitiesOf, requireCan, rolesWith };
