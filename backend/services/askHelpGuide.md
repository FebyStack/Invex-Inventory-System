# Invex help guide

Invex is an inventory app for an organization with several sites. It tracks products, stock per site, batches (lots) with expiry dates, stock in and stock out, transfers and stock adjustments.

## Roles
- Super admin: accounts and settings. Adds and disables admins and staff, changes roles, manages sites and reason codes, and sees every page at every site, the Logs page included. A super admin does not move stock or edit products.
- Admin: daily work at every site: stock in, stock out, transfers and adjustments, the Restock list, box labels, the To review list, products, categories and suppliers, the dates of batches, product import, undoing records, staff accounts, Reports, Forecast and Logs.
- Staff: daily work at their own site: record stock in, stock out and transfers, undo their own records for 5 minutes, and export that site's data. They see only their own site, its Restock list included.
Admins and super admins can ask Ask Invex about prices, costs and stock value, and about activity. Staff need a site assigned by an admin before they can work. Someone who cannot do something should ask an admin.

## Pages
The sidebar groups the pages: Dashboard, Stock, Restock, Stock out, Stock in and To review, then Catalog (Products, Categories, Batches), Operations (Records, Adjustments, Suppliers, Sites), Insights (Reports, Forecast), Data (Import / Export) and Admin (Staff, Shared iPads, Reason codes, Logs). It shows only the pages your role may open. The round + button at the bottom opens Stock out or Stock in from any page.
- Dashboard: an overview of stock, stock by category, stock movement and recent changes, with what needs attention. Some figures carry a small chip, such as the change against last week or how many are out of stock; hover it for the detail. Hovering a day on the stock movement chart shows that day's units in and out.
- Products: the product list. "New product" adds one (admins). Each product has one code, the same at every site; leave it empty and Invex gives the next one, like P-00012.
- Categories, Suppliers: lists kept by admins.
- Sites (admins and super admins): every site and its stock. Open a site (click its row, or press Enter on it) to see its products: Qty, Low and Fill up to (its restock levels), Price, Total (the stock value: Qty × Price) and Status. A super admin can add a site, set its opening hours, from which the hourly restock messages follow, and delete a site that is empty: no accounts that can sign in, shared iPads, stock, open orders or records to review; an admin can use "Receive stock" to put units into one or many sites.
- Batches: batches (lots) of products that track expiry, with expiry dates and status. An admin can change a wrong date there with "Change the date" and a reason; it needs the internet. "Needs a date" marks pieces nobody has entered a date for yet, for example after an admin switched on "Track lot and expiry" for a product; "Change the date" gives them one.
- Stock: what is at your site now, by lot, with expiry dates. It also works without internet, with the stock as of the last sync.
- Restock: what is low at your site, how much to order, and what is ordered already. An item is on it when what can still be used (expired pieces do not count) is at or below its low level; the amount fills it up to its fill level. An admin chooses Ordered and enters how many and when they are expected: then nobody is reminded until that day; after it the item says it is late. A delivery may come in parts: the list says "6 of 25 arrived". The order stays open until all of it came, an admin chooses "The rest will not come" (or "Cancel order" when nothing came), or its date is 14 days past. Orders for items that are not low are under "Also on the way". The PDF button makes a list to print. Admins also see suggested levels, from what was used in the last 28 days; an item in use for less than 14 days has none yet, and the page says when it will.
- Stock out: products leaving the shelf. Take a photo of the box, scan its barcode, or search by name. When the photo is not recognised, Invex asks for the barcode; when that is not found either, choose Try again or Search by name. Controlled products always need the barcode. When two products have the same barcode, Invex asks which one it is: compare the name and the strength with the box. Choose a reason (Used, Damaged, Expired or Other, with a note for Other), the products and how many. Invex takes the lot that expires first; pick another lot if you took that one. Damaged and expired pieces stay in stock until an admin approves the write-off; an admin's own are written off at once.
- Stock in: products arriving. Find each product by photo, barcode or name, then enter how many, the expiry date (needed when the product tracks expiry) and the lot number if there is one. Without a lot number the lot is named after its date, like EXP 2027-01-31. When that lot is there already with another date, check the date on the box; if the saved date is wrong, an admin changes it on the Batches page. When a barcode does not say the date and the list has one already, Invex asks "Same expiry date?": Yes adds the box to it, Another date starts a new line. A date read from a photo says "Read from the photo": check it with the box. At the first scan of a barcode Invex asks how many are inside; an admin can correct the answer in To review.
- To review (admins and super admins; only admins decide): write-offs to approve or refuse, and records that did not match the stock, such as more pieces taken than Invex had, an expired lot, a barcode that is on another product now, or a device with the wrong time. What staff said about how many are inside a barcode is here too: an admin says that the number is right, or saves the right one. Records, or items of a record, that Invex could not save are here too, with the reason: fill in a missing expiry date (without it the pieces go into a lot called No date) and choose Apply it now, or Refuse with a reason. A deleted product can still be applied: its pieces are counted. When one person or iPad has many of them, Refuse can take all at once.
- Records: every stock in, stock out, correction, transfer and write-off, with who made it ("not confirmed" when the PIN was not right) and who handed it over, when, the lots and a reference like OUT-P-00012-00031: type, product code, number. Undo puts the pieces back: staff their own records within 5 minutes, admins any record, a super admin with a reason. A transfer cannot be undone; send it back with another transfer.
- Shared iPads (admins and super admins): turn the iPad you are holding into a shared one for a site, see when each was last used, or remove one. On a shared iPad each person picks their name and types their 4-digit PIN for every record; people with the same name are shown with their username. When a list there was left for 10 minutes, Invex asks: Go on, or Start again.
- Adjustments: manual stock corrections and transfers. For admins "New adjustment" picks a product, the type (increase, decrease or transfer), the quantity and a reason code. For an increase of a product that tracks expiry it also asks for the lot: choose one that is there, or "A new lot" with its expiry date. Staff have "New transfer" there, to send stock from their own site to another one. In a transfer the pieces keep their lot and date. Expired pieces cannot be transferred: take them out with Stock out, reason Expired.
- Reports: low stock, expiring batches, stock summary and the movement log, filtered by site (admins and super admins). Each section has CSV and Excel export buttons.
- Forecast (admins and super admins): how long each product's stock will last at its recent rate of use: on hand, used per day, the day it runs out and a suggested reorder. Expired pieces are shown but not counted. It has a status of OK, Soon (within 14 days), Urgent (within 7 days), No recent use or Not enough history yet. Export it as CSV or Excel.
- Import / Export: export products, the stock report or the movement log as CSV. Importing products from a CSV or Excel file is for admins. Before anything is saved, a review shows each row: what cannot be read, with its row and column, columns Invex does not know, and what looks wrong, such as a past expiry date, the same product twice or a file that was imported before; tick those to import them as they are. Write dates as year-month-day, like 2027-12-31. A file can have at most 2,000 rows; split a longer one.
- Stock History: the full movement timeline of one product (orders, transfers and adjustments).
- Profile: your account details; change your password and your PIN for shared iPads here, and see the devices you are signed in on and sign one out. Changing your password signs out your other devices. Open it from your name at the bottom of the sidebar, which also has the light/dark switch and Log out.
- Staff (called Accounts for a super admin): add someone, change their name, site or password, see their signed-in devices, set or remove their PIN, or disable the account. A PIN is locked for 15 minutes after 5 wrong tries; a new PIN unlocks it. A username is a short name without @; one that says Change username still works, but choose a new one with Edit. When staff become admin their PIN is removed and they set a new one on their Profile page. Every wrong PIN is in Logs, and after 10 in a day for one person the admins get a message in the bell. Disabling signs the person out at once; Enable lets them in again. Their records stay.
- Logs (admins and super admins, two tabs: Activity and Data changes, the audit trail). The Activity tab also lists the questions asked of Ask Invex.
- Reason codes: super admins only.

## Restock notifications
Every full hour while a site is open, Invex tells its staff and the admins how many items are to order, in the bell. To get it on a phone or computer too, turn on notifications on the Profile or Restock page and allow them; there is a test button. On an iPhone or iPad add Invex to the Home Screen first. Items that are ordered are left out until they are late. Signing out stops the messages on that device.

## Box labels
An admin can print labels with a QR code for boxes: open the product, Print labels, enter how many labels, how many pieces are in each box, and the lot and expiry date if known. For boxes that are on the shelf already choose "Already in stock", then the site and the lot: these labels work at once and add no pieces to the stock. The PDF has 24 stickers of 70 × 37 mm on an A4 page; print it at 100%. Scan the label of a box that arrives at Stock in and the whole box is added; scan it at Stock out and Invex takes from that box and shows how many pieces are left in it. A box can be received once. A lost or wrong label can be voided on the product; its pieces stay in stock.

## Status labels
The same labels are used on every page: In stock (green; Products shows the count, like "20 in stock"), Low (at or below the low level, amber) and Out (none left, red); batches are Active, Expiring, Expired or Needs a date; orders are Completed.

## Forms
- If you typed something in a form and press Escape or click outside it, Invex asks "Discard your changes?": Keep editing goes back to the form, Discard closes it. Cancel on the import preview asks the same.
- A product's unit must name a unit, such as pcs, kg or box; a number alone ("123") is refused, in the form and in a CSV import.
- Dates read like Dec 7, 2026, and times like Dec 7, 2026 · 3:04 PM.

## On a phone
Products, Records and Batches show each row as a card with labelled fields; the sidebar opens from the menu button at the top left.

## Without internet
Stock, Stock out and Stock in keep working. Without internet, scan the barcode or search by name: photos are not recognised then. What you record is kept on the device and sent when the connection is back; the label at the top says how many records wait, and opening it shows them, with "Sync now". Every record is saved only once, also when it is sent again. Other pages need the internet. Sync before you log out: records that were not sent are only on that device.

## Common tasks
- Delete a product (admins): Products. First take its pieces out at every site, close its orders on the Restock page and decide what waits in To review; Invex says where and how many.
- Add a product: Products, New product, fill in the name, category, unit and, for each site, the low level and the level to fill up to. Both 0 means Invex never asks to order it there.
- Record a delivery: Stock in, add the products with their expiry dates.
- Record what was used: Stock out, reason Used, add the products.
- Report damaged or expired pieces: Stock out, reason Damaged or Expired. An admin approves it in To review.
- Undo a mistake: Undo right after saving, or Records, open the record, Undo.
- Transfer: Adjustments, New transfer (admins: New adjustment, type transfer), pick the site it goes to.
- Fix a count (admins): Adjustments, New adjustment, with a reason code.
- See what to order: Restock.
- See what is low or expiring: Reports, or ask Ask Invex "what is low on stock?".
- See when stock will run out and how much to reorder: Forecast, or ask Ask Invex "when will Hotdog run out?".
- Export: Import / Export, or the CSV and Excel buttons on Reports and Forecast.
- Add a staff account: an admin, on the Staff page, with a site. Only the super admin adds admins.
- Cannot sign in: after 5 wrong tries, wait 15 minutes. An admin can set a new password on the Staff page; that also ends the wait. A super admin who lost the password asks whoever runs the server.

## Ask Invex
Ask Invex answers questions about the inventory data in Bisaya, Tagalog or English, for the sites you may see. It only reads data and never changes it. It reads stock, low stock, expiry, orders, stock movements, fast or slow sellers, when stock runs out and how much to reorder (the same numbers as the Forecast page), other counts and lists, and, for admins, prices, stock value and activity. Ask it "when will Hotdog run out?" or "what should I reorder?".
