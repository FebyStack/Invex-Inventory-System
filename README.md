# Invex

Inventory for a business with several sites: products with photos and barcodes, stock per site, batches with expiry dates,
stock in and stock out (also without a connection), transfers that are sent and counted, stock corrections, alerts, reports, a stock forecast, and **Ask Invex**,
a question box that answers from the data.

Built for an Advanced Database course, so a lot of the work lives in PostgreSQL: stored procedures, triggers,
an audit trail, views and a read-only role.

## Stack

| Part | What |
|---|---|
| Backend | Node.js + Express (`server.js`, `backend/`) |
| Database | PostgreSQL, schema `invex` (`database/`). The team shares one database on Supabase. |
| Frontend | React + Vite + TypeScript (`frontend/`). |
| Sign-in | Invex's own sessions. Supabase Auth checks the passwords when it is configured, otherwise the database does. |
| AI | Groq, for Ask Invex, the forecast summaries and reading what is printed on a box. Optional: without a key those three are off. |

## Run it

You need Node.js 20 or newer, [pnpm](https://pnpm.io), and a PostgreSQL database (local, or the shared Supabase one).

```bash
pnpm install
cp backend/.env.example backend/.env    # then fill it in; ask a teammate for the shared database password
pnpm dev                                 # the API on http://localhost:3000
```

In a second terminal, the frontend with hot reload:

```bash
cd frontend
cp .env.example .env
pnpm dev                                 # http://localhost:5173, proxies /api to the backend
```

Or build it once (`cd frontend && pnpm build`) and the backend serves it on port 3000.

Never commit a `.env` file. `backend/.env.example` explains every setting. `JWT_SECRET` (32 characters or more) is
always required. `TRUST_PROXY` must be exactly the number of proxies in front of the server: 1 unless set, 0 when nothing sits in
front of it. Too high, and anyone can make up the address they come from, so the limit on wrong passwords stops nobody. Too
low, and everybody seems to come from one address, so one person's wrong passwords lock out all. `CORS_ORIGIN` stays empty unless another website may call the API.

### First set-up

There is no sign-up page. On a database that has every migration, a script creates the sites and the one super admin:

```bash
cp clinic.setup.example.json clinic.setup.json   # fill it in; git ignores it
node scripts/setup-clinic.js                     # shows which database it would write to, changes nothing
node scripts/setup-clinic.js --yes               # does it; asks for the password without showing it
```

It is safe to run again: it updates names and the opening hours in the file, and never makes a second super admin. The super admin then adds the admins,
and admins add the staff, on the Accounts page (admins see it as Staff).

**A lost password.** Staff ask an admin, admins ask the super admin: a new password is set on the Accounts page. When the super
admin loses theirs, whoever runs the server gives them a new one there. It cannot be done from the app or over the web:

```bash
node scripts/setup-clinic.js --new-password        # shows the database and the super admin, changes nothing
node scripts/setup-clinic.js --new-password --yes  # asks for the new password twice, without showing it
```

The super admin is then signed out everywhere and signs in with the new password. The activity log shows that it was done.

### Hourly restock messages and push

From opening to closing time of a site, every full hour in Manila, its people and the admins hear how many items are to order:
in the bell, and on their phone when they turned that on. The clinic's server needs, in `backend/.env`:

- no `RESTOCK_SENDER=off` line. Every other server on the same database keeps it: the first one to reach an hour sends it.
- a pair of push keys, made once: `node -e "console.log(require('web-push').generateVAPIDKeys())"` into `VAPID_PUBLIC_KEY` and
  `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT=mailto:` with an address of whoever runs the server. A new pair ends every
  subscription. Without them the bell works and push is off.

Push needs https and an outgoing connection to the push services of Google, Apple and Mozilla. A message never names a product or a site.
A shared iPad gets no push.

### A computer that is not the clinic's server

Your own computer, a test server, a second one for a demo: when it uses the same database, its `backend/.env` needs these lines.
`backend/.env.example` has them. Only the clinic's server goes without the first two.

| Line | Without it |
|---|---|
| `BACKUP_HOUR=off` | it takes the night's backup in place of the clinic's server, or reports that it failed |
| `RESTOCK_SENDER=off` | it sends the hourly restock messages first, perhaps without push |
| `NOTIF_SCAN_INTERVAL_MS=0` | it looks for low stock and expiry dates too; one server is enough |

### Backups

Every night at 02:00 in Manila the clinic's server saves everything Invex knows, photos included, in one encrypted file. A server
that was off at that hour does it when it starts. Each file is read back before it counts. When a night fails, the super admin
gets a message in the bell, and the System page says why; **Back up now** is there too. A backup that was cut off because the
server stopped is tried again the same day, three times at most.

**Set it up once**, on the clinic's server, in `backend/.env`:

| Setting | What to put |
|---|---|
| `BACKUP_KEY` | 64 characters that lock the files. Make them once: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. **Keep a copy somewhere else**, on paper or in a password manager, not only on the same computer: without it no backup can be read, not even by you. Files made with an older key need that older key. |
| `BACKUP_DIR` | The full path of a folder for the files, like `/Volumes/Backups/invex`. Make it yourself, outside the folder of Invex. Another disk, or a folder that is copied to another place: a backup on the computer that breaks is no backup. When the files that were in it are gone, because the disk is not connected for example, Invex says so and writes nothing. For a new disk, copy the old files to it first, or name another folder. After a restore the old files must be in the folder that is named. A file that is there is never replaced: the new one gets the time in its name. |
| `BACKUP_HOUR` | The hour, 0 to 23. Leave the line out for 02:00. Every other server on the same database keeps `BACKUP_HOUR=off`. |
| `BACKUP_KEEP_DAYS` | How many days files are kept, 30 unless set. The dates in the names count. The last 30 days that have a backup always stay (never fewer than 7), so a clock that is wrong cannot take them. When a file has a date that is still to come, the System page says so. |

The server also needs the PostgreSQL tools `pg_dump` and `pg_restore`, of the same version as the database (`SHOW server_version`;
for 17 on a Mac: `brew install postgresql@17`, and its `bin` folder on the path). Older ones are refused, and so are 17 and newer on
a database older than 17: what they write could not be put back into it. Supabase: use the session pooler (port 5432), not the
transaction pooler (6543), which `pg_dump` cannot use. Then start Invex again, sign in as the super admin and choose
**Back up now**.

**Putting a backup back.** A backup only ever goes into a new, empty database, so trying it out is safe. Do try it once, before
you need it. You need the file (`invex-2027-01-31.dump.enc`), the `BACKUP_KEY` it was made with, and a computer with Invex and
the PostgreSQL tools on it.

1. Stop Invex, so that nobody saves anything while you work: Ctrl+C in the window where it runs, or, where a service of the
   computer runs it, stop that. (Only trying it out? Leave it running, and end after step 4.)
2. Make an empty database, on the same database server: `createdb -h localhost -U postgres invex_restored`, or the SQL
   `CREATE DATABASE invex_restored`. Use the same database user as Invex does.
   *The database server itself is gone?* Install PostgreSQL or make a new Supabase project, and put its address, user and
   password in `backend/.env`. A new Supabase project already has an empty database called `postgres`: write `DB_NAME=not_yet` in
   `backend/.env` for now, and use `postgres` where these steps say `invex_restored`.
3. Look first. In the folder of Invex: `node scripts/restore-backup.js /Volumes/Backups/invex/invex-2027-01-31.dump.enc invex_restored`.
   It shows the file and the database, and changes nothing.
4. The same line with ` --yes` at the end does it. It checks the whole file before it writes anything, and either everything goes
   in or nothing does. At the end it lists the rows in every table and the pieces in stock at each site: see whether that looks right.
   Then it lists the shared iPads with their site and the day they were set up, and asks which are still in use. Name only those you
   are sure of, or press Enter for none: a removed iPad would work again, and you can confirm the others later in Invex.
5. Start Invex with the new database:
   - A backup from before an update of Invex lacks the newer files of `database/migrations/`. The script names them, each with its
     command, like `psql -h localhost -p 5432 -U postgres -d invex_restored -v ON_ERROR_STOP=1 -f database/migrations/028_name.sql`.
     Run them in the folder of Invex, in that order. When it names none, there is nothing to do.
   - In `backend/.env`, set `DB_NAME=invex_restored` (or end the address in `DATABASE_URL` with it). A new computer needs the whole
     `backend/.env`: `BACKUP_KEY` before step 3, and `BACKUP_DIR` and the other settings now.
   - Copy the older backup files into `BACKUP_DIR` if they are not in it.
   - Start Invex: `pnpm start` in the folder of Invex, or start its service. If it still runs, stop it first (step 1).
6. Everything is as it was when the backup was made; the script says when that was. **Before the others start, do again what was
   changed after it:**
   - Stock in, stock out, transfers and counts that were sent after that time are gone, also from the devices. Enter them again, or
     count every product. Until then the stock in Invex is not what is on the shelf.
   - Everybody is signed out and signs in again.
   - Accounts that were disabled since then work again. Disable them. Make new accounts again.
   - Roles, sites, passwords and PINs are the old ones. Change again what was changed.
7. Then the shared iPads. One that is not confirmed reads and sends nothing, says so on its screen, and keeps what waits on it. An
   admin confirms those that are still in use on the page **Shared iPads**. An iPad that was removed since the backup is on that page
   again: remove it. Set up new ones again. One you confirmed in step 4 sends what it has as soon as Invex runs.
8. Look at **To review**. Devices send the records they still have. What belongs to a product or a
   transfer that is lost waits there: make the product or the transfer again by hand, then refuse it. What was saved under an
   account or an iPad that is not in the backup stays on the device ("Needs attention"). Enter it by hand.

   New products, orders and transfers get much higher numbers than before, like `P-1000043`. That is meant: a number that was given
   out after the backup must never come again. For the same reason use only this script. A database that was put back another way,
   with `pg_restore` or by Supabase, does not have these higher numbers, and records from devices could reach the wrong product.
9. Leave the old database alone until you are sure. Nothing here deletes it.

"Not restored:" is followed by the reason, and the database is still empty then. *Another BACKUP_KEY*: find the key of that time.
*Damaged or cut off*: take the file of another night. Accounts and passwords come back with the data. Where Supabase Auth checks
the passwords and the project is new, it does not know them yet: put the new project's `SUPABASE_*` values in `backend/.env` and run
`pnpm users:import:supabase`, or leave them empty, and Invex checks the same passwords itself.
On a new database server Ask Invex's own login has no password yet: run `database/migrations/013_ask_reader_login.sql` again and
do the manual step at its top.

## Test the API with Swagger

With the backend running and `NODE_ENV=development`, open [Swagger UI](http://localhost:3000/api-docs/). Expand
`GET /health` and select **Try it out** → **Execute** to check the connection.
The OpenAPI server already includes the `/api` prefix.

For protected endpoints, execute `POST /auth/login` with an Invex test account,
copy the response's `token` into **Authorize**, and then execute the endpoint. The token
lasts 15 minutes; `POST /auth/refresh` gives a new one. Swagger can do what the account's role and site allow. Write requests
affect the database connected to the backend, so use a test database for them.

The [OpenAPI JSON](http://localhost:3000/api-docs/openapi.json) can also be imported
into Postman.

## The database

`database/database.sql` builds the schema on an empty database. The files in `database/migrations/` are applied
after it, in name order.

| Migration | Adds |
|---|---|
| 001 – 004b | Notifications, product notes, user roles, transfer adjustments |
| 005 | `audit_logs` and the audit triggers on five tables |
| 007 | The stock procedures |
| 009 | Reporting views: audit trail, low stock, expiring batches |
| 010 | Forecast: `fn_avg_daily_usage`, `vw_stock_forecast` |
| 011 – 013 | Ask Invex: `fn_top_movers`, question memory, the `ask_v_*` views, the read-only `invex_ask_reader` login |
| 014 | Batch quantities catch up with stock; `vw_batch_drift` |
| 015 | The procedures rewritten to match the app, batch rules as database functions, `fn_validate_stock_out` |
| 016 | The read functions behind stock, low stock and expiring batches |
| 017 | The Ask Invex views become security barriers |
| 018 | `submissions`: a form sent twice moves the stock once |
| 019 | Roles `admin` and `staff`, `sessions`, `sign_in_tries`, disabled accounts, alerts per site, one code per product |
| 020 | Records from devices: `submissions.result`, what a stock out was for, `stock_reviews` for what an admin has to look at. Drops the two order procedures and `fn_calculate_order_total` |
| 021 | Products: strength, form, maker, photos (`product_photos`), barcodes (`product_barcodes`), the count of photo readings (`photo_reads`). `fn_product_label`: name and strength together. New products track expiry unless told otherwise |
| 022 | Undo (who, when, why), shared devices (`devices`), PINs (`users.pin_hash`), which device made a record, the reviews `person` and `no_barcode` |
| 023 | Stock levels per site (`low_level`, `fill_level`) instead of `products.reorder_level`; the restock list (`fn_restock`, `restock_orders`), opening hours, `restock_sends`, notifications read per person, `push_subscriptions`, `box_labels` |
| 024 | What can be used (`vw_usable_stock`) behind the restock list, forecast and Ask Invex; orders stay open until all of it came (`open_restock_orders`); a product in use cannot be deleted; another date is another lot (`fn_lot_for`), also in a transfer; lots without a date yet (`fn_undated_lots`); "today" is the date in Manila; barcodes on more than one product; more kinds of review; a deleted site stays empty (`trg_site_open`); records that come late may name a deleted product; when a PIN was changed (`users.pin_changed_at`), `devices.pin_contents_since`, `sessions.handed_over`, the alert `WRONG_PINS` |
| 025 | Transfers in steps (`transfers`, `transfer_items`, `transfer_lots`): request, send, receive. The database refuses that one person sends and receives. The one-step transfer goes: `sp_transfer_stock`, `fn_move_batches`, type `TRANSFER` in `sp_adjust_stock`. Reviews and alerts of transfers, boxes on their way |
| 026 | Counts (`counts`, `count_tasks`, `locations.daily_counts`): the only way to correct the stock. `open_counts` and `open_shorts` say what staff may not see yet; reason code `COUNT`; a correction can be without a person (`stock_adjustments.user_id`), keeps its lots and the device |
| 027 | The System page and backups: `security_events`, `server_errors`, `push_failures`, `backup_runs`, `users.guide_seen_at`, notifications of the type BACKUP |

To set up an empty database: `pnpm db:migrate:supabase` (it reads `backend/.env`; despite the name it works on any
PostgreSQL). Later migrations are applied one file at a time by whoever owns the shared database.

**019, 020, 023 and 025 each go live together with the code that uses them**: older code reads columns 019 and 023 remove, and calls
the procedures 020 and 025 drop. Codes that a product had only at one site are not kept. After 019, never run an older migration again; the script above refuses to.
When one from 018 on is missing, the log and the System page name its file, `GET /api/health` answers 503 and the sign-in page says that Invex is being updated.
Each file from 018 on can run twice. When 022 to 025 run again on a database that has later ones, a NOTICE names the files that have to run after it; run those too, because older functions are back. 019 and 021 stop with an error then and change nothing.
Uploads are no longer written to disk: empty `backend/uploads` once on a server that ran an earlier version.
**021, 022, 024, 026 and 027 go first, then their code**, which needs them. Products from before it have no photos until an admin adds them.

### Stored procedures

The app calls these through `backend/src/utils/callProcedure.js`. None of them commits; the caller's transaction
does, so a refusal undoes everything.

| Procedure | Used by |
|---|---|
| `sp_adjust_stock` | an approved write-off |
| `sp_soft_delete_product` | `DELETE /api/products/:id` |

Stock in, stock out, transfers and counts are saved in JavaScript (`backend/services/records`, `transferService.js`, `countService.js`), because each line names its lots. So are
undoing a record (`backend/src/models/stockModel.js`) and the product import (`backend/models/importModel.js`), which writes its pieces down as a delivery.

### Audit trail

Every insert, update and delete on `products`, `product_barcodes`, `product_stock`, `orders`, `stock_adjustments`, `stock_reviews` and `users`
writes a row to `audit_logs` with the old and new values and who did it. The author is the signed-in user: the backend sets
`app.user_id` for each transaction (`backend/src/utils/transaction.js`, `backend/src/config/db.js`).

## Products, photos and barcodes

- **Two strengths are two products.** Name, strength, form and maker together must be new; `250MG` and `250 mg` count as the
  same, `250` and `250 mg` do not. `backend/src/utils/strength.js` decides, and says "not the same" when it is not sure.
- **Photos.** A new product needs a photo of the front and the back, as JPEG: at most 1280 px and 1.5 MB, with a small copy.
  They are kept in `product_photos` only. The server takes out everything a phone adds, such as the place and the time.
- **Barcodes.** One code belongs to one product, until an admin says that another one has it too (`shared`): some makers use one
  code for two strengths. A scan then asks which one it is. EAN-8, UPC, EAN-13 and ITF-14 forms of one number are the same code,
  and the product number is taken out of a GS1 code. How many are inside a pack is asked at its first scan; an admin sees what
  staff answered under To review and can correct it.
- **Reading the box.** `POST /api/products/read-photos` sends the photos to Groq and answers with what is printed, for
  someone to check. It saves neither the photos nor the answer, only that a reading happened: at most `PHOTO_READS_PER_DAY`.
  When it fails or takes over 8 seconds, the form is filled in by hand.
- The import (CSV or Excel) makes products without photos. A row goes to an existing product when name and strength
  agree, however they are spelled; the review says when the spelling differs.
  Dates are `YYYY-MM-DD` or date cells; what cannot be read or looks wrong is named by row before anything is saved. At most 2,000 rows at a time.

## Records from devices

Stock in, stock out and the sending and receiving of a transfer are saved on the device first and sent with `POST /api/sync`, so they work without a connection.

- **Once.** Every record has an id made by the device. The server keeps the first answer in `submissions` and gives it
  again when the record comes back, so sending again is always safe.
- **Never lost.** A record the person can still change (`live`) is refused with a reason. One made earlier is saved as far
  as it can be, and an admin gets a review (`stock_reviews`) of what did not match. Items that cannot be saved are held in a
  review that names them: the admin applies them later, fills in a missing expiry date, or refuses them.
- **The server decides** who made it and at which site, from the session, and corrects the time with the device's clock.
- **Damaged and expired** pieces stay in stock until an admin approves the write-off.
- **On the device** (`frontend/src/lib/offline`). A record that fails alone does not hold up the others; it is tried again more
  and more rarely. One that may have reached the server is never called undone or removed: it is undone there at the next
  connection, and a message says how that went. When the browser deleted waiting records, a message names them to the person who made them. After 7 days
  without a connection the app locks and keeps only what waits.
- **iPhone and iPad.** Safari deletes what a site keeps, so there records wait only in Invex on the Home Screen
  (`frontend/src/lib/homeScreen.ts`). In the browser saving needs a connection. When the answer to a list gets lost there, Invex
  first finds out whether that list is saved, and says so, before it saves another one. iOS 16.4 or newer.
- **New versions** are taken only when every file is exactly the one of the build (`frontend/vite.config.ts`), so nothing between
  the server and the device may change them. A version that raised the number of the device database (`db.ts`) cannot be
  rolled back: publish a corrected one.

`GET /api/sync/snapshot` is all a device may keep: the products (with their barcodes) and lots of one site, no prices or suppliers. A new kind
of record is a file in `backend/services/records` with `capability`, `validate` and `apply`, registered in its `index.js`.

## Transfers

A site asks for stock (optional), the other one sends it, and the first one counts what arrived.

- **On the way.** Sent pieces leave the stock at once and are at neither site until somebody receives them, with their lot and date.
  A box whose label was scanned travels as a box.
- **Counted, not read.** People at the receiving site are never told how many were sent before they counted; no route, list, alert or
  answer of Ask Invex says it. `database/tests/transferBlind.test.js` walks all of them. Nor does Invex tell admins by itself: they press
  **Show the number sent** (`GET /api/transfers/:id/sent`), or look it up in Records, the movement log, the history of a product, the audit
  log or Ask Invex.
- **Two people.** Who sent it does not receive it, and nobody sends what they asked for. An admin may receive with a reason. The database refuses it too.
- **Missing pieces** keep the transfer open until an admin says found, returned or lost. After 24 hours on the way both sites get a reminder every day.
- **It does not come.** When a request is declined, or an admin stops a request or a transfer, the site that waits for it is told, in the bell and by push.
- **Cancel** (admin): the pieces are back in stock only when the sending site says they are there. **Reverse** (admin): a received transfer
  returns to the lots it came from, as a transfer of its own.
- **A delivery of a product that is on its way** is asked about: receive the transfer, or a separate delivery, which an admin looks at.
- **In the app.** Send (`/scan/send`) and Receive (`/scan/receive`) use the scanner of stock in and out and work without a connection; asking,
  declining, cancelling and the decisions of an admin (`/transfers`) need one. The page shows only the steps the server lists in `actions`.

## Finding a product, undo and shared iPads

- **Scan.** `POST /api/scan/code` finds the product of a barcode, or all products that have it. `POST /api/scan/photo` has Groq read a photo of the box and
  compares name and strength with the products (`backend/services/matchService.js`). It names one product only when both are
  certainly the same; otherwise it gives up to three to pick from, or none. For a controlled product only the barcode counts,
  and when other products have it too, only after somebody chose (`chosen` in the record).
  Neither the photo nor what was read is kept.
- **Undo.** `GET /api/records` lists everything that moved stock. `POST /api/records/:kind/:id/undo` puts the pieces back into
  the lots they came from, once. Staff undo their own for 5 minutes, admins anything. What has been used since cannot be
  undone: count it instead. A transfer is not undone here: an admin takes it back as a whole (see Transfers).
- **Shared iPads.** An admin turns a browser into a device of one site with `POST /api/devices`. It stays signed in until
  an admin removes it, and may call only the routes listed in `backend/middleware/authMiddleware.js`.
- **PIN.** On a shared iPad each record names a person, with their 4-digit PIN encrypted for exactly that record
  (`backend/src/utils/pinBox.js`; the key comes from `JWT_SECRET`, so a new secret makes waiting PINs unreadable). Five
  wrong ones lock the person for 15 minutes; ten within a day tell the admins in the bell. A record made without a connection is saved even when its PIN is wrong; an
  admin then sees "person not confirmed". People with the same name are shown with their username.
- **A list somebody left.** When nobody touched a list on a shared iPad for 10 minutes, or somebody finished a record there since,
  Invex asks whether to go on or start again.

## Tests

```bash
pnpm test
```

Needs a local PostgreSQL (`psql`, `createdb`, `dropdb` on the path). Every run rebuilds a throwaway database called
`invex_test` from `database/database.sql` and the migrations. It never touches Supabase.

Other checks, against a running server on a test database: `scripts/smoke-test.sh` (as an admin) and
`node scripts/run-postman.js` (as the super admin). See `.env.example`.

## Layout

```
server.js               starts the HTTP server, the alert checks, the hourly restock messages and the nightly backup
backend/routes          every request the API accepts, and who may make it
backend/middleware      sign-in, role and site checks, uploads, errors
backend/controllers     one handler per request
backend/models          SQL for each kind of record
backend/services        alerts, restock messages, push, backups, PDFs, Ask Invex, forecast, Groq, Supabase Auth
backend/assets          the font of the PDFs: IBM Plex Sans, SIL Open Font License (`fonts/OFL.txt`)
backend/src             app setup, config, shared helpers (transactions, procedures, stock rules)
database/               schema, migrations, tests
frontend/src            the React app
scripts/                clinic set-up, restoring a backup, checks and evaluation runs
```

## Roles

| Role | Can |
|---|---|
| `super_admin` | Adds and disables admins and staff, manages sites, sees every site, the reports, the logs and how the server is doing, makes a backup, undoes a record. Moves no stock. |
| `admin` | All inventory work at every site: products, stock, counts, undo, reports, logs. Adds and disables staff. |
| `staff` | Day-to-day stock work, counts and records at their own site |

`backend/src/utils/capabilities.js` is the only place that says what a role may do.

Accounts are disabled, never deleted: the person is signed out everywhere at once, and their records keep their name.
After 5 wrong passwords in 15 minutes an account waits 15 minutes on that network; after 30, the whole network does. A new
password ends the wait of that account.
A site can be deleted when nothing belongs to it any more: no accounts that can sign in, shared iPads, stock, open orders or
records to review.
