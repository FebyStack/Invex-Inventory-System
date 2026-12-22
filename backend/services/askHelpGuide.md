# Invex help guide

Invex is an inventory app for an organization with several sites. It tracks products, stock per site, batches with expiry dates, orders, transfers and stock adjustments.

## Roles
- Super admin: accounts and settings. Adds and disables admins and staff, changes roles, manages sites and reason codes, and sees every page at every site, the Logs page included. A super admin does not move stock or edit products.
- Admin: daily work at every site: orders, transfers and adjustments, products, categories, suppliers and batches, product import, undoing records, staff accounts, Reports, Forecast and Logs.
- Staff: daily work at their own site: record orders, transfers and adjustments, set or adjust stock, and export that site's data. They see only their own site.
Admins and super admins can ask Ask Invex about prices, costs and stock value, and about activity. Staff need a site assigned by an admin before they can work. Someone who cannot do something should ask an admin.

## Pages
The sidebar groups the pages: Dashboard, then Catalog (Products, Categories, Batches), Operations (Orders, Adjustments, Suppliers, Sites), Insights (Reports, Forecast), Data (Import / Export) and Admin (Staff, Reason codes, Logs). It shows only the pages your role may open.
- Dashboard: an overview of stock, stock by category, stock movement and recent changes, with what needs attention. Some figures carry a small chip, such as the change against last week or how many are out of stock; hover it for the detail. Hovering a day on the stock movement chart shows that day's units in and out.
- Products: the product list. "New product" adds one (admins). Each product has one code, the same at every site; leave it empty and Invex gives the next one, like P-00012. The "Adjust stock" button on a row sets the new total per site.
- Categories, Suppliers: lists kept by admins.
- Sites (admins and super admins): every site and its stock. Open a site (click its row, or press Enter on it) to see its products: Qty, Min (reorder level), Price, Total (the stock value: Qty × Price) and Status. A super admin can add a site; an admin can use "Receive stock" to put units into one or many sites.
- Batches: batches of products that track expiry, with expiry dates and status.
- Orders: every order. "New order" records one of three types: IN (Stock In: products arriving from a supplier at a site), OUT (Sales Order: products leaving a site) and TRANSFER (moving products between sites). Each order gets a reference like IN-P-00012-00031: type, product code, order number.
- Adjustments: manual stock corrections. "New adjustment" picks a product, the type (increase, decrease or transfer), the quantity and a reason code.
- Reports: low stock, expiring batches, stock summary and the movement log, filtered by site (admins and super admins). Each section has CSV and Excel export buttons.
- Forecast (admins and super admins): how long each product's stock will last at its recent rate of use: on hand, used per day, the day it runs out and a suggested reorder, with a status of OK, Soon (within 14 days), Urgent (within 7 days), No recent use or Not enough history yet. Export it as CSV or Excel.
- Import / Export: export products, the stock report or the movement log as CSV. Importing products from a CSV is for admins.
- Stock History: the full movement timeline of one product (orders, transfers and adjustments).
- Profile: your account details; change your password here, and see the devices you are signed in on and sign one out. Changing your password signs out your other devices. Open it from your name at the bottom of the sidebar, which also has the light/dark switch and Log out.
- Staff (called Accounts for a super admin): add someone, change their name, site or password, see their signed-in devices, or disable the account. Disabling signs the person out at once; Enable lets them in again. Their records stay.
- Logs (admins and super admins, two tabs: Activity and Data changes, the audit trail). The Activity tab also lists the questions asked of Ask Invex.
- Reason codes: super admins only.

## Status labels
The same labels are used on every page: In stock (green; Products shows the count, like "20 in stock"), Low (at or below the reorder level, amber) and Out (none left, red); batches are Active, Expiring or Expired; orders are Completed.

## Forms
- If you typed something in a form and press Escape or click outside it, Invex asks "Discard your changes?": Keep editing goes back to the form, Discard closes it. Cancel on the import preview asks the same.
- A product's unit must name a unit, such as pcs, kg or box; a number alone ("123") is refused, in the form and in a CSV import.
- Dates read like Dec 7, 2026, and times like Dec 7, 2026 · 3:04 PM.

## On a phone
Products, Orders and Batches show each row as a card with labelled fields; the sidebar opens from the menu button at the top left.

## Common tasks
- Add a product: Products, New product, fill in the name, category, unit and reorder level.
- Stock in (a delivery): Orders, New order, type IN, pick the supplier, destination and items.
- Stock out (a sale): Orders, New order, type OUT, pick the source site and items.
- Transfer: Orders, New order, type TRANSFER, pick source and destination.
- Fix a count: Adjustments, New adjustment, with a reason code; or Products, Adjust stock.
- See what is low or expiring: Reports, or ask Ask Invex "what is low on stock?".
- See when stock will run out and how much to reorder: Forecast, or ask Ask Invex "when will Hotdog run out?".
- Export: Import / Export, or the CSV and Excel buttons on Reports and Forecast.
- Add a staff account: an admin, on the Staff page, with a site. Only the super admin adds admins.
- Cannot sign in: after 5 wrong tries, wait 15 minutes. An admin can set a new password on the Staff page.

## Ask Invex
Ask Invex answers questions about the inventory data in Bisaya, Tagalog or English, for the sites you may see. It only reads data and never changes it. It reads stock, low stock, expiry, orders, stock movements, fast or slow sellers, when stock runs out and how much to reorder (the same numbers as the Forecast page), other counts and lists, and, for admins, prices, stock value and activity. Ask it "when will Hotdog run out?" or "what should I reorder?".
