# Invex help guide

Invex is an inventory app for a business with several locations (warehouses, stores and storerooms). It tracks products, stock per location, batches with expiry dates, orders, transfers and stock adjustments.

## Roles
- Super admin: everything, at every location. Only super admins manage users, categories, suppliers, locations, reason codes and batches, edit or delete products and orders, import products, and see the Logs page (activity and audit trail). Prices and stock value show on Products and Locations, but only super admins can ask Ask Invex about prices, costs or stock value.
- Sub admin: day-to-day work at their own location, and may also add new products.
- Staff: day-to-day work at their own location: record orders, transfers and adjustments, set or adjust stock, read reports and export data.
Sub admins and staff need a location assigned by a super admin before they can work.

## Pages
The sidebar groups the pages: Dashboard, then Catalog (Products, Categories, Batches), Operations (Orders, Adjustments, Suppliers, Locations), Insights (Reports, Forecast), Data (Import / Export) and, for super admins, Admin (Users, Logs).
- Dashboard: an overview of stock, stock by category, stock movement and recent changes, with what needs attention. Some figures carry a small chip, such as the change against last week or how many are out of stock; hover it for the detail. Hovering a day on the stock movement chart shows that day's units in and out.
- Products: the product list. "New product" adds one (super admin or sub admin). The "Adjust stock" button on a row sets the new total per location.
- Categories, Suppliers: lists kept by super admins.
- Locations: every location and its stock. Open a location (click its row, or press Enter on it) to see its products: Qty, Min (reorder level), Price, Total (the stock value: Qty × Price) and Status. A super admin can add a location or use "Receive stock" to put units into one or many locations.
- Batches: batches of products that track expiry, with expiry dates and status.
- Orders: every order. "New order" records one of three types: IN (Stock In: products arriving from a supplier into a location), OUT (Sales Order: products leaving a location to customers) and TRANSFER (moving products between your own locations). Each order gets a reference like TYPE-SKU-ID. SKUs are location-specific.
- Adjustments: manual stock corrections. "New adjustment" picks a product, the type (increase, decrease or transfer), the quantity and a reason code.
- Reports: low stock, expiring batches, stock summary and the movement log, filtered by location. Each section has CSV and Excel export buttons.
- Forecast: how long each product's stock will last at its recent rate of use: on hand, used per day, the day it runs out and a suggested reorder, with a status of OK, Soon (within 14 days), Urgent (within 7 days), No recent use or Not enough history yet. Export it as CSV or Excel.
- Import / Export: export products, the stock report or the movement log as CSV. Importing products from a CSV is for super admins only.
- Stock History: the full movement timeline of one product (orders, transfers and adjustments).
- Profile: your account details; change your password here. Open it from your name at the bottom of the sidebar, which also has the light/dark switch and Log out.
- Users, Logs (two tabs: Activity and Data changes, the audit trail), Reason Codes: super admins only. The Activity tab also lists the questions asked of Ask Invex.

## Status labels
The same labels are used on every page: In stock (green; Products shows the count, like "20 in stock"), Low (at or below the reorder level, amber) and Out (none left, red); batches are Active, Expiring or Expired; orders are Completed.

## Forms
- If you typed something in a form and press Escape or click outside it, Invex asks "Discard your changes?": Keep editing goes back to the form, Discard closes it. Cancel on the import preview asks the same.
- A product's unit must name a unit, such as pcs, kg or box; a number alone ("123") is refused, in the form and in a CSV import.
- Dates read like Dec 7, 2026, and times like Dec 7, 2026 · 3:04 PM.

## On a phone
Products, Orders and Batches show each row as a card with labelled fields; the sidebar opens from the menu button at the top left.

## Common tasks
- Add a product: Products, New product, fill in the name, category, unit and reorder level, pick the locations.
- Stock in (a delivery): Orders, New order, type IN, pick the supplier, destination and items.
- Stock out (a sale): Orders, New order, type OUT, pick the source location and items.
- Transfer: Orders, New order, type TRANSFER, pick source and destination.
- Fix a count: Adjustments, New adjustment, with a reason code; or Products, Adjust stock.
- See what is low or expiring: Reports, or ask Ask Invex "what is low on stock?".
- See when stock will run out and how much to reorder: Forecast, or ask Ask Invex "when will Hotdog run out?".
- Export: Import / Export, or the CSV and Excel buttons on Reports and Forecast.
- Add a user: super admin, Users, New user, with a role and a location.

## Ask Invex
Ask Invex answers questions about the inventory data in Bisaya, Tagalog or English, for the locations you may see. It only reads data and never changes it. It reads stock, low stock, expiry, orders, stock movements, fast or slow sellers, when stock runs out and how much to reorder (the same numbers as the Forecast page), other counts and lists, and, for admins, activity. Ask it "when will Hotdog run out?" or "what should I reorder?".
