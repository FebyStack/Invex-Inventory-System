# Invex: system context

What a new teammate (or an AI assistant) needs to work on Invex without re-reading the code. Checked against the repo
on 2026-12-23. Running it, setting it up and the stored procedures: `README.md`. Day-to-day state and decisions:
`PROJECT.md`.

## 1. What it is

Invex is a web-based inventory system for an organisation with several sites. It tracks products, how many of each sit
at each site, batches with expiry dates, stock coming in and going out, counts, transfers between sites, and who
did what.

- Repo: `FebyStack/Invex-Inventory-System`, branch `main`.
- The app says "Site"; the database, the API paths and the field names still say `location`.

## 2. Stack

| Layer | What |
| --- | --- |
| Runtime | Node.js, CommonJS, one process (`node server.js`), port 3000: the API, `/ws` and the built frontend |
| API | Express 4, JSON, mounted under `/api` |
| Database | PostgreSQL, schema `invex`, driver `pg` with a connection pool |
| Sign-in | Sessions in `invex.sessions`; passwords checked by Supabase Auth or against the bcrypt hash |
| Realtime | WebSocket at `/ws` (`ws` package), from the app's own page only. The access token goes as the second subprotocol (`invex`, token), so no log of addresses keeps it; `?token=` still works for an app that was not updated yet. Not for shared devices |
| Frontend | React, Vite and TypeScript in `frontend/`, built to `frontend/dist` |
| Files | Multer uploads, kept in memory and never on disk; CSV and Excel import/export with Papaparse and ExcelJS |
| Email | Nodemailer, optional. Without SMTP settings the alerts stay in the app |
| Push | `web-push`, optional: without VAPID keys only the bell |
| PDFs, QR codes | `pdfkit` with IBM Plex Sans (`backend/assets/fonts`), `zxing-wasm` |
| AI | Groq, optional: Ask Invex, the forecast summary, reading the photos of a box |

## 3. How a request travels

1. `backend/src/app.js` lets only `POST /api/auth/login`, `/refresh`, `/logout`, `/api/sync/handover` and
   `GET /api/health` through without an access token. Everything else is 401.
2. `authenticate` reads the session, the person, their role and their site from the database on every request, so a
   change works at once. `req.user` has `id, username, role, location_id, capabilities`.
   Then `backend/middleware/limits.js`: how often one person or shared device may ask for what costs much, and how many
   reports are made at the same time; exports one by one, because of their memory. 429 `TOO_MANY_REQUESTS` with `retry_after_seconds`; the app sends waiting
   records again by itself. One person also gets at most half of the database connections (`takeShare` in `db.js`).
3. `requireCan('<capability>')` on the route: 403 `NOT_ALLOWED`.
4. The controller validates, then `scopeLocation(req, res, id)` holds staff to their own site: 403
   `LOCATION_FORBIDDEN`. A single record of another site is 404 (`seesSite`).
5. The model runs the SQL. A write that touches several tables runs inside `withTransaction`, the only place that
   says BEGIN and COMMIT.
6. Bodies are at most 100 KB. `/api/sync`, `/api/products` and `/api/scan` are mounted before the shared parser and sign the
   person in first: 500 KB for records, 6 MB for the three product routes that take photos, 3 MB for the photo of a scan.
   `backend/middleware/readInput.js` looks at every query and body once, before the route: one value where one belongs, days
   that exist, no control characters. A new field that is a list or an object is named in its `COMPOUND`. Records from
   devices are cleaned instead (`syncService`), never refused for this.
7. Every answer carries the headers of `backend/middleware/securityHeaders.js`. Its content policy lists all that the app
   may load; the fonts are the app's own files (`frontend/public/fonts`). Something from another address needs a line there.
8. A query without an answer is given up after 35 seconds and its connection thrown away (`backend/src/config/db.js`); the
   database stops one itself after 30. A job that needs longer says so for that query.
9. The answer is `{ success, data }` or `{ success: false, message, code? }`. Throw `HttpError(status, message)` for an
   expected failure.

## 4. Roles

`backend/src/utils/capabilities.js` is the only place that knows roles. Never test a role name anywhere else.

| Capability | staff | admin | super_admin |
| --- | --- | --- | --- |
| `stock.move`: stock in, stock out, scanning, their own PIN, saying how many are in a pack | own site | yes | no |
| `transfers.move`: ask for, send, decline and receive transfers, say that a cancelled one is back | own site | yes | no |
| `transfers.manage`: cancel a transfer, decide about missing pieces, take one back, receive what they sent themselves (with a reason) | no | yes | no |
| `stock.count`: count what is there. A small difference is corrected at once; a bigger one of staff waits for an admin | own site | yes | no |
| `stock.correct`: changing the date of a lot | no | yes | no |
| `records.view` | own site | yes | yes |
| `records.undo.own`: undo what they made themselves, for 5 minutes | yes | no | no |
| `records.undo`: undo any record, at any time | no | yes | yes, with a reason |
| `restock.order`: say that an item was ordered, or cancel that | no | yes | no |
| `restock.alerts`: get the hourly restock message | own site | yes | no |
| `reviews.decide`: write-offs, held records and the rest of the review list | no | yes | no |
| `products.edit`: products with their photos, barcodes and levels, box labels, reading photos, categories, suppliers, product import | no | yes | no |
| `users.staff`: staff accounts | no | yes | yes |
| `users.admins`: admin accounts, changing a role | no | no | yes |
| `settings.manage`: sites with how many products each counts a day, the alert scan | no | no | yes |
| `system.view`: how the server is doing, "Back up now", the alert of a failed backup | no | no | yes |
| `devices.manage`: shared iPads | no | yes | yes |
| `sites.all` | no | yes | yes |
| `analytics.view`: reports, forecast, money in Ask Invex | no | yes | yes |
| `logs.view`: activity log and audit trail | no | yes | yes |

Staff need `users.location_id`; it is NULL for the others. Nobody can change their own role or disable themselves. The
API never gives `super_admin`: `scripts/setup-clinic.js` makes the only one, and gives them a new password when it is lost.

## 5. Sign-in and accounts

- `POST /api/auth/login` (username or email) answers a 15-minute access token and sets the cookie `invex_session`
  (HttpOnly, SameSite=Strict, 30 days, sent to `/api`). `POST /api/auth/refresh` trades the cookie for a new token, or says
  why not: `SESSION_ENDED`, `SESSION_EXPIRED`, `NO_SESSION`. The cookie of an ended session still works for one thing:
  `POST /api/sync/handover` keeps what the device had not sent, for an admin to decide. That ends when the device says it is
  done, after 1,000 records or after 14 days (`sessionModel.HANDOVER`). Records of an account or shared iPad that Invex does not
  know (after a backup was put back) stay on the device until an admin signs in there. They are then held in the admin's name with
  `details.made_as`, the name the device kept; every page shows that name as the maker, "(not confirmed)".
- A session ends at sign-out, when the account is disabled, when an admin sets a new password, or from the list of
  signed-in devices. Changing your own password ends your other sessions. Open sockets close with code 4401.
- A session is opened by `sessionModel.signIn`, on the locked account: only while the password that was checked is still the
  current one. Who may change an account, and what is changed, is decided the same way (`userModel.lockAccounts`).
- An edit sends and changes only what was changed (`frontend/src/lib/changed.ts`); of two people who change the same field, the
  last one wins.
- A username has no `@`, one spelling (NFC) and no spaces around it (`backend/src/utils/username.js`). Older ones keep working;
  the Accounts page asks to change them.
- When staff become admin their PIN is removed and they are signed out: whoever set it, or their password, may know it.
- Wrong passwords are counted in `invex.sign_in_tries`: 5 in 15 minutes for one account from one address, 30 for all
  accounts from one address. Then 429 `TOO_MANY_TRIES` for 15 minutes. A new password ends the wait of that account, not that of
  the address. The address is right only when `TRUST_PROXY`
  is exactly the number of proxies in front of the server: too high and anyone can make up their address, too low and all
  people share one.
- There is no sign-up. Accounts are disabled (`users.disabled_at`), never deleted.
- **Shared devices.** `POST /api/devices` ends the admin's session in that browser and starts one of the device (`sessions.device_id`,
  no person). `req.user` then has `id: null`, `device`, one site and what staff may do, and only the routes listed in
  `authMiddleware.js` answer; no live alerts and no push. Ask `everySite(user)`, never `can(role, 'sites.all')`: a device never sees another site.
- **Who did it** comes as `who`: a person and their PIN in an envelope that fits one request and exactly its contents, once
  (`pinBox.js`; the same list of contents in `frontend/src/lib/pin.ts`). `pinService.check`
  opens it, counts wrong tries on `users` outside the transaction of the save (a refused save keeps the count) and gives back the
  person; `asPerson` does this for the routes, `syncService` for records. A PIN is never returned, logged or saved in clear.
  Every wrong one is in the activity log (`PIN_WRONG`); 10 for one person in 24 hours are an alert for the admins, once a day.
  A record from before the last change of the PIN is not compared with it. Records sealed as before 024 count until that
  device sends a new seal (`devices.pin_contents_since`; a device registered since then needs it from the start).
- On a shared device a list that nobody touched for 10 minutes asks before it goes on (`frontend/src/lib/offline/leftList.ts`),
  and people with the same name are shown with their username.
- Passwords need 12 characters or more, with upper case, lower case and a number.

## 6. Database

| Table | Holds |
| --- | --- |
| `users`, `sessions`, `sign_in_tries` | accounts, signed-in devices, wrong passwords |
| `devices` | shared devices, each of one site. A person's PIN is on `users`: `pin_hash` (bcrypt), `pin_failed`, `pin_locked_until`, `pin_changed_at` |
| `locations` | the sites: `name`, `code` (unique), `open_time`, `close_time`, `daily_counts` (how many products to count a day) |
| `categories`, `suppliers`, `reason_codes` | lists that products, orders and corrections point at. Nobody edits reason codes: corrections of a count have `COUNT` |
| `products` | `name`, `strength`, `form`, `maker` (together unique), `sku` (unique; the app calls it Code), `unit_price`, `track_expiry`, `is_controlled` (scan the barcode to take it out), `front_text` and `back_text` (what was read from the photos) |
| `product_photos` | front and back, each as a JPEG with a small copy. The only place a photo is kept |
| `product_barcodes` | `code` (14 digits for a product number; once per product, on several when an admin said so), `pack_size` (NULL: not asked yet) |
| `photo_reads` | one row per photo reading, for the daily limit: who, when, how it ended. Nothing of the photo |
| `product_stock` | quantity of one product at one site, never below 0, with that site's `low_level` and `fill_level`. No row: never stocked there |
| `restock_orders`, `restock_receipts` | what an admin marked as ordered, and which stock in brought how much of it. `open_restock_orders` (a view) is what is still waited for |
| `restock_sends` | one row per site and hour: the hourly message was sent, or there was nothing to say |
| `box_labels` | one row per printed box label: `code`, `pieces`, `pieces_left`, `status` (printed, in_stock, in_transit, empty, void) |
| `product_batches` | batches (lots) per product and site. `expiry_date` is empty for pieces nobody has entered a date for yet |
| `orders`, `order_items` | saved stock ins and stock outs, one line per lot (older rows can be transfers). `short_quantity`: pieces taken that Invex did not have |
| `stock_reviews` | what an admin has to look at: write-offs, held records (only the fields their kind knows: `services/records/fields.js`), and records that did not match the stock |
| `stock_adjustments` | corrections: of a count (`COUNT`, with their lots in `lots`), approved write-offs, and those typed in by hand before 026. `user_id` is empty when a shared device does not know who |
| `counts` | one row per product counted: `counted`, `expected`, `difference`, `status`, and the correction or stock out it led to |
| `count_tasks` | what each site counts on a day. `open_counts` (a view): those of today nobody counted yet, those that were asked for (`asked_at`) until a later count stands, and counts that were taken back; `open_shorts`: records that asked for more than there was of such a product |
| `transfers`, `transfer_items`, `transfer_lots` | transfers: who asked, sent, counted, cancelled and why; one row per product (requested, sent, received, what became of the missing ones); the lots and boxes that travel |
| `location_transfer_logs` | transfers from before 025, only read |
| `submissions` | one row per saved form or device record, so sending it twice moves the stock once. `result`: the first answer to a device record |
| `activity_logs` | what people did, written by the API |
| `audit_logs` | old and new row as JSON, written only by triggers |
| `notifications`, `notification_reads` | low-stock, expiry, restock, transfer and wrong-PIN alerts, each for one site; who read which |
| `push_subscriptions` | browsers that want push messages, each tied to a session: it is deleted when the session ends |
| `security_events` | wrong passwords and PINs, locked PINs, tries on a disabled account: which account, never what was typed |
| `server_errors` | what went wrong inside the server: route, kind of error and place in the code, never a value |
| `push_failures` | push messages that did not arrive, counted per hour and reason |
| `backup_runs` | one row per backup, made or failed, with the reason |
| `ask_history`, `forecast_summaries` | Ask Invex questions, saved summaries |

Triggers write the audit trail, stamp `deleted_at`, and refuse a row that points at something deleted. The views named
`ask_v_*` are the only thing Ask Invex's own database login may read.

## 7. Business rules

- **A deleted site stays empty.** Deleting is refused while accounts, shared devices, stock, open orders, open transfers or records to review
  belong to it. `trg_site_open` refuses whatever arrives after that (400 `INVALID_SITE`), at the same moment too.
- **Stock never goes below zero.** The column has a CHECK, and stock rows are locked in product order before a change.
- **One code per product**, the same at every site. Without one, a new product gets the next free `P-00001`.
- **Strengths are never mixed up.** `backend/src/utils/strength.js` is the only judge of "the same strength"; unsure means no.
  Wherever only a name is shown it is `invex.fn_product_label(name, strength)`.
- **Barcodes** go through `parseCode` (`backend/src/utils/barcode.js`), when saved and when looked up. Deleting a product frees its codes.
  Never look for "the" product of a code: there can be several, and then a person chooses. A controlled product counts as scanned only
  when somebody `chosen` it. A record with a code that is only on another product now is saved, with a review (`other_product`).
- **How many are inside** a barcode is saved at once when staff answer it, with a review (`pack_size`) that does not touch the status of
  the record and stays when the record is undone. Deciding it with another `pack_size` corrects the barcode, not the stock. The first
  answer stays; another number goes into the review that waits (`details.others`) with who said it, or into a new one.
- **Expiry dates at stock in.** A code without a date never takes the date of the line on the list by itself: the app asks once for each
  date. After that the count names the date, and `Another date` puts the last box on a line of its own (with the number somebody typed,
  when that is less than the box). A date read from a photo says so on the line until somebody changes it.
- **What the AI reads is a suggestion.** `readBox` (`backend/services/photoReadService.js`) checks every field, saves nothing
  but the count, and answers within 8 seconds or says why not. It never stops anyone.
- **What a photo matches** is decided by `matchService`: one product only when name and strength are certainly the same and no
  other fits. When unsure it lets the person choose, or says it does not know. Controlled products need their barcode.
- **Batches follow the stock.** Stock out takes the lot that expires first and never an expired one, unless the record was
  made offline: then it is saved and an admin looks at it. A product that does not track expiry is never blocked by a date.
- **Another date is another lot**, called `<name> (<date>)` when the name is taken: in stock in and in `invex.fn_lot_for` (transfers).
  The date of a lot stays: an empty one makes room (`fn_lot_make_room`: hidden as `<name> (<date>)`), and shows again when its pieces come
  back by an undo or a transfer. Expired lots do not travel. Every added piece of a product that tracks lots names its lot; when
  tracking is switched on, what is in no lot goes to the lot `No date` (`invex.fn_undated_lots`).
- **The date of a lot** is changed in one place: `PUT /api/batches/:id/expiry`, by an admin, with a reason, in the activity log.
  Pieces without a date can get it in parts; boxes with a label stay with the lot of their label. The page sends the date it showed, so
  nobody overwrites a date they have not seen, and offers to print the labels that show the old date.
- **Today** is the date in Manila: `(now() AT TIME ZONE 'Asia/Manila')::date`, never `CURRENT_DATE`.
- **Old columns without a time zone** (`timestamp`) hold the clock of the database. `utils/dbTime.js` reads them in the database's zone,
  whatever the server's is; filter them with `manilaDayStart`, never with a bare date. New columns are `timestamptz`.
- **Stock in, stock out and both ends of a transfer** come only through `POST /api/sync` (`backend/services/syncService.js`): saved once, never lost,
  person and site from the session. `live` records can be refused; earlier ones are saved with a review, or held.
  One item that cannot be saved never holds up the others: only those items are held, in one review, and an admin applies them
  later (also of a deleted product), fills in a missing expiry date, or refuses them. At most 100,000 pieces in one record.
  What an admin applied of it is a record of its own (`rest_of` in the details of the review): undoing the first one leaves it, and says so.
  When the database is busy the device gets `TRY_LATER` for that record, or 503 when it is gone, and sends it again.
- **The same thing entered twice** has two ids, so saving each record once does not stop it. `backend/services/entered.js` compares a stock in, stock out
  (write-offs too) or sending with what the site recorded around it, before anything moves: the same product with the same number within an hour,
  or a whole list of two or more within 12 hours, unless both name other labels or, at stock in, other expiry dates. `live` it is refused with
  `MAYBE_TWICE` and what is there (`twice`); later those items are held. `again` in the record names what somebody saw and said is something else.
  `frontend/src/lib/offline/entered.ts` has the same rules for the device, over what waits there and `recent` of the snapshot, so the question comes
  before saving, also without a connection. Another number is not noticed: a count finds that. `recent` says what people entered, by product, never what was there.
- **On the device** (`frontend/src/lib/offline/sync.ts`) a record that may have been sent is never called undone or removed; it is
  undone in Invex at the next connection. On an iPhone or iPad records wait only in Invex on the Home Screen, not in the browser.
  There a list is kept with its id (`unanswered.ts`) from before it is sent until somebody was told what became of it, and
  nothing else is saved before `POST /api/sync/settle` said whether Invex has it. If it has not, that id is closed for good.
  Every page that saves a list does it through `useSaveList.ts`.
- **Write-offs.** Pieces reported damaged or expired stay in stock until an admin approves; then a stock adjustment takes
  them out. An admin's own are approved at once.
- **Transfers** (`backend/services/transferService.js`; `transferSend.js` and `transferReceive.js` in `services/records`): `requested` →
  `in_transit` → `received`, or `short` until an admin decided about every missing piece (found, returned, lost). Also `declined`,
  `cancelling` → `cancelled`, `reversed`. Sent pieces are at neither site: sender + on the way + receiver + lost is always what there was.
  Lock order: review, transfer, sites, stock, lots, labels.
- **The number sent is a secret** for people of the receiving site until their count is saved, also the number asked for and what is said
  after a cancel. `show` in `transferService.js` hides it; whatever else reads `transfers` or `transfer_items` must do so too
  (`transferBlind.test.js` walks every route). The count screen shows only the names of the products, to admins too, and asks about each one
  that was not counted (`frontend/src/lib/transfers.ts`, test `deviceTransfers.test.js`). Admins can count at every site, so they see the
  number only where they look it up: `GET /transfers/:id/sent` when they press the button, Records and its export, the movement log, the history
  of a product, the audit log and Ask Invex. No other page may have it; the dashboard leaves it out of Activity (`uncounted`) and of the
  chart until the count. The same test walks every route as an admin.
- **Two people per transfer.** Who sent it does not receive it, nobody sends what they asked for, and somebody unknown (a shared device without
  a PIN that fits) counts as the same person. Only an admin passes, with a reason. Two constraints on `transfers` say the same.
- **A transfer made offline** is saved as far as it can be; what no longer fits (received or cancelled meanwhile, the same person) is held for
  an admin. More counted than sent is not added to the stock: review `transfer_difference`.
- **Stock in of a product that is on its way** asks first (409 `TRANSFER_ON_WAY`, or `comingWith` from the list on the device); a separate delivery gets a review, and refusing that undoes it.
- **The stock changes in no other way** than stock in, stock out, a transfer, a count, an approved write-off, or the undo of one of them. The first
  pieces of a new product and those of an import are stock in too (`deliver` in `backend/services/records/stock.js`: one order for each site,
  note "First stock" or "Import"), so stock is always the sum of its movements. Only pieces from
  before 026 can be without one. `counts.test.js` tries every old address.
- **A count** (`services/records/count.js`, `services/countService.js`) is a record like stock in. It is compared with the stock at the moment it was
  made: pieces that are reported damaged or expired and wait for an admin may be in it or not. Up to 5 pieces and up to 10% off is corrected at
  once, together with what the other counts of 7 days corrected there the same way since an admin last counted or approved (`addUp`;
  `countModel.recent` goes by when the server got them, as a device can give any date; the review says it as `details.week`, for admins only);
  more waits (`count_difference`), and approving applies the difference, so what moved since stays. Missing pieces come off the lots that
  expire first; found ones go to the lot `No date`. A count that waits is a record of its own (`count` in `recordModel.js`), so who made it can
  undo it; once decided, its correction is the record. When staff take a count back, `counts.taken_back_at` is set until an admin has seen it: the product is in
  `open_counts` until somebody counts it, and that count, right or not, tells admins about all of them (`details.twice`, or a review `counted_twice`
  that staff never get); a large one that nobody counts again comes to To review after the next day (`countService.tellForgotten`). "Record as used" makes it a stock out instead.
- **Counted while a transfer was open**: when its pieces come into a stock, or leave it again by a reverse, each of its two sites whose last count of
  the product before that was made after the sending has to count it again (`countModel.askAgain`, called by `transferService.bring`, and by a
  late count for steps that Invex has already), because nobody can know on which side of the count the pieces were. Not where a count that waits, or is `closed`,
  found just as many more. "More came than was sent" asks both sites (`countModel.ask`). The product stays on the list, also on later
  days and at a site with 0 daily counts, until a count made after `asked_at` stands; one that waits holds it back, and once decided it is asked again.
- **Whatever changes the stock before a count that is saved already** (a late record, an undo, a decision about an older count) runs inside
  `countService.around()`: it takes the later corrections back, lets the change happen, and compares those counts again. So the stock stays what
  was counted, and an admin gets a `count_changed`. `countRandom.test.js` plays random days against a model of its own.
- **Locks**: what is about a count holds the `product_stock` row first, then the review or the record (`recordModel.lock`, `reviewModel.lock`).
  An undo and a decision that the database stops all the same (`40P01`) run once more: `withTransaction(work, { again: true })`, only for work
  that changes nothing but the database. More than 2,147,483,647 pieces are refused in words (`TOO_MANY_IN_STOCK`), never sent again.
- **While a write-off waits, two numbers can be right**: the stock with those pieces and without them. A count between the two is right only
  within the small limit of one of them; else it is off by what lies between it and the nearer one (the lower one when both are as near).
  `invex.fn_count_expected` (028) says so for `counts.expected`; the limit is also in `countService.js`, and a test compares the two.
- **A count that left out pieces of a waiting write-off** believed that they go. When that write-off is refused or taken back, they are noted in
  `counts.returned`, and the last count that stands is compared again (`settle` in `countService.js`): a small difference (added up as above), one that is
  no larger than an admin approved, or a count of the admin who ends the write-off, is corrected at once; any other waits
  (`count_difference`). A correction is never larger under the name of who approved it than what they approved, and once an admin approved a count, only who may undo
  the records of others undoes its correction. The answer names it in `counts`. Earlier counts keep the
  note, and are looked at when the ones after them are refused or undone.
- **A count is blind.** Five products a day per site (chosen once, `countModel.today`), and until one is counted, staff and shared devices see
  `null` for how many there are: no finished stock figure, and no number that gives it in one step (what a stock out was short of). `countModel.told`
  lists what an answer may keep; a new field is hidden until it is named there. A new route that shows stock uses `open_counts`, and one that
  shows what a record took uses `open_shorts` (`countBlind.test.js` walks every route). Movements can still be added up; that is accepted.
- **A count that finds more than expected, while a transfer with that product to or back to the site was open** when it was made, may have found
  its pieces: nobody pressed Receive, or It is back, yet, or missing ones turned up. It always waits, however small it is and whoever
  counted; the review names the transfers (`transferModel.openAt`, `details.transfers`, admins only). `approve`: the pieces are really extra;
  `transfer`: they are those of the transfer, which puts them in itself, before or after; the count is `closed` and changes nothing. An admin who counts
  is asked before it is saved (409 `TRANSFER_ON_WAY`, answered by `of_transfer`). A sending or receipt that comes late makes the counts at the
  other site ask too (`transferModel.otherSite`). Only the last count can wait: an earlier one that would is `closed`. When the pieces that
  such a count added are used already it stays as it is, and `count_changed` names the transfer. While such a count waits, the transfer cannot be reversed.
- **Undo** (`backend/services/recordService.js`) is the only way back: every piece returns to its lot, once, under the locks
  record, stock, lots. Refused when the pieces were used since, or are in another lot since (`LOT_MOVED`:
  they got a date). The record stays in the list as undone. A transfer is taken back with `reverse` instead.
- **Soft delete.** `DELETE` sets `is_deleted`. A product is not deleted while a site has pieces of it, an order for it or a transfer with it
  is open, or a review of it waits. The other way round too: when an admin applies a late record, a record is undone, or pieces of a transfer
  arrive or come back, and a deleted product has pieces then (or, after a late sending, on their way), it is back in Products (`productModel.bringBack`, `RESTORE_PRODUCT` in
  the activity log, `back` in the answer), or that is refused because another product has its name or its category is deleted.
- **Low** means one thing: `fill_level` above 0, and stock minus expired lots at or below `low_level`. `invex.fn_restock` is the only
  place that says so; the restock list, the alerts, the reports and Ask Invex all read it.
- **What can be used** is stock minus expired lots: `invex.vw_usable_stock`, the one definition behind `fn_restock`, the forecast, the
  dashboard and Ask Invex. Expired pieces are named apart.
- **Restock.** Ordered items are quiet until the day they are expected, then `late`. Stock in made after an order fills it, oldest order
  first. An order is open until all of it arrived, an admin closes it, or its expected date is more than 14 days past; what is still to
  come counts as ordered. Undoing a stock in opens it again.
- **Suggested levels** divide what was used by the days the item is in use at that site, at most 28; under 14 days there is none.
- **Import.** At most 2,000 rows. An Excel file is read in a thread of its own, with a limit on what it unpacks to. The upload
  saves nothing and names what it cannot read (row and column) and what looks wrong. Text cells stay text, dates are YYYY-MM-DD or
  date cells. What looks wrong (`warnings`) is saved only when the person ticked it. The levels go to the site of the row. A CSV
  file is UTF-8 or UTF-16; any other is read as Windows-1252, with a `note`. A UTF-8 file with a few broken letters stays UTF-8, and
  those rows are to be corrected. Two columns with one name are refused. A row finds its product as the product form does (`nameKey` in
  `backend/src/utils/strength.js`: name and strength, however they are spelled); when only the spelling differs that is a warning, and
  when it can be several products the row is to be corrected. The order of the rows decides nothing but which price is the last. The
  commit saves all rows with one statement per step (`backend/models/importModel.js`), because every other save of a product waits for it.
- **The hourly message** (`backend/services/restockService.js`, looked at every minute): whoever inserts the row of a site and hour in
  `restock_sends` sends it, so two servers send once, and a server that stops half way does not repeat it.
- **Push** names no site: the message is read on a locked screen. It (`backend/services/pushService.js`) connects only to public https addresses, follows no redirect, and never logs an address
  or a key. A message has a number and a link, never a product.
- **Backups** (`backend/services/backupService.js`, looked at every minute): from `BACKUP_HOUR` on, whoever inserts the night's row in
  `backup_runs` makes it; one runs at a time. Who makes it holds a database lock on a connection of its own: an open row without
  that lock is of a server that stopped, whoever looks next closes it (`stopped`), and that night is free again. `pg_dump` is encrypted on its way to the disk and read back before it counts. A
  failure is a row and an alert to the super admin, never a crash. `scripts/restore-backup.js` writes only to an empty database that
  is not the app's. A new migration goes on top of `MIGRATIONS` in `systemModel.js`:
  when the database misses one, the log (at the start too) and the System page name its file, and `GET /api/health` is 503 `UPDATING` (no names), which
  the sign-in page shows.
- **What is noted about trouble** (`backend/models/eventModel.js`, `describeError.js`) holds no password, PIN, token, photo, request
  body or SQL value, nor does the log. An unknown name is counted, not kept. At most 10 alike an hour and 1,000 a day; 90 days.
- **Every activity action has a name to show** in `backend/src/utils/actionNames.js`; a test fails while one is missing.
- **A file shows what its page shows.** `GET /export/records` and `/export/transfers` go through `show` of `recordService` and
  `transferService`: a number a person may not know yet is an empty cell. What was written off is one piece of SQL (`WRITTEN_OFF` in
  `reportModel.js`) for the totals by month and the comparison of the sites.
- **Box labels.** A box comes in whole, once, and gives at most `pieces_left`. A label for a box that is in stock already
  (`in_stock` when it is made) adds nothing, and is refused for more pieces than its lot has without a label or a waiting write-off;
  without lots, undoing the delivery makes such labels `printed` again. Its row is locked after
  the stock rows. Taking pieces without scanning the box leaves `pieces_left` as it was, but never above what its lot has. A label counts as the barcode of a
  controlled product. A box that is sent whole travels (`in_transit`) and works at no site until it is received; from part of a box the pieces
  travel loose and the label stays.
- **Alerts.** A scan runs every 15 minutes and after each stock write: what is low, and batches that expire within 7 days. Staff get
  the alerts of their own site. Reading one hides it for that person only.

## 8. API

`backend/src/openapi.js` lists every endpoint with the capability it needs. Open it at `/api-docs` when the server runs
with `NODE_ENV=development`. `database/tests/access.test.js` checks every route against every role.

## 9. Conventions

- Branch, then a pull request into `main`; the project owner reviews.
- SQL objects are always written with the schema: `invex.products`. New names use `fn_`, `sp_`, `trg_`, `vw_`.
- Never edit an applied migration; add the next one. Each can run twice without error, but after 019 no older one may
  run again. Apply with `psql -v ON_ERROR_STOP=1 -d <database> -f database/migrations/<file>.sql`.
- Tests are in `database/tests` (`pnpm test`). They build their own local database and never touch Supabase.
