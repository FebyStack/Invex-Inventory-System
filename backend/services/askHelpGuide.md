# Invex help guide

Invex is an inventory app for a business with several locations (warehouses, stores and storerooms). It tracks products, stock per location, batches with expiry dates, orders, transfers and stock adjustments.

## Roles
- Super admin: everything, at every location. Only super admins manage users, categories, suppliers, locations, reason codes and batches, edit or delete products and orders, import products, and see the Logs page (activity and audit trail). Only super admins see prices and stock value.
- Sub admin: day-to-day work at their own location, and may also add new products.
- Staff: day-to-day work at their own location: record orders, transfers and adjustments, set or adjust stock, read reports and export data.
Sub admins and staff need a location assigned by a super admin before they can work.

## Pages
- Dashboard: an overview of stock, stock by category, stock movement and recent changes, with what needs attention.
- Products: the product list. "New product" adds one (super admin or sub admin). The "Adjust stock" button on a row sets the new total per location.
- Categories, Suppliers: lists kept by super admins.
- Locations: every location and its stock. A super admin can add a location or use "Receive stock" to put units into one or many locations.
- Batches: batches of products that track expiry, with expiry dates and status.
- Orders: every order. "New order" records one of three types: IN (Stock In: products arriving from a supplier into a location), OUT (Sales Order: products leaving a location to customers) and TRANSFER (moving products between your own locations). Each order gets a reference like TYPE-SKU-ID. SKUs are location-specific.
- Adjustments: manual stock corrections. "New adjustment" picks a product, the type (increase, decrease or transfer), the quantity and a reason code.
- Reports: low stock, expiring batches, stock summary and the movement log, filtered by location, with Export.
- Import / Export: export products, the stock report or the movement log as CSV. Importing products from a CSV is for super admins only.
- Stock History: the full movement timeline of one product (orders, transfers and adjustments).
- Profile: your account details; change your password here. Open it from your name at the bottom of the sidebar, which also has the light/dark switch and Log out.
- Users, Logs (two tabs: Activity and Data changes, the audit trail), Reason Codes: super admins only.

## Common tasks
- Add a product: Products, New product, fill in the name, category, unit and reorder level, pick the locations.
- Stock in (a delivery): Orders, New order, type IN, pick the supplier, destination and items.
- Stock out (a sale): Orders, New order, type OUT, pick the source location and items.
- Transfer: Orders, New order, type TRANSFER, pick source and destination.
- Fix a count: Adjustments, New adjustment, with a reason code; or Products, Adjust stock.
- See what is low or expiring: Reports, or ask Ask Invex "what is low on stock?".
- Export: Import / Export, or Export on the Reports page.
- Add a user: super admin, Users, New user, with a role and a location.

## Ask Invex
Ask Invex answers questions about the inventory data in Bisaya, Tagalog or English, for the locations you may see. It only reads data and never changes it.
