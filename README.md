# Invex

Inventory for a business with several sites: products with photos and barcodes, stock per site, batches with expiry dates,
stock in and stock out (also without a connection), transfers, stock corrections, alerts, reports, a stock forecast, and **Ask Invex**,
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
always required. `TRUST_PROXY` is the number of proxies in front of the server: 1 unless set, 0 when nothing sits in
front of it. `CORS_ORIGIN` stays empty unless another website may call the API.

### First set-up

There is no sign-up page. On a database that has every migration, a script creates the sites and the one super admin:

```bash
cp clinic.setup.example.json clinic.setup.json   # fill it in; git ignores it
node scripts/setup-clinic.js                     # shows which database it would write to, changes nothing
node scripts/setup-clinic.js --yes               # does it; asks for the password without showing it
```

It is safe to run again: it updates names and the opening hours in the file, and never makes a second super admin. The super admin then adds the admins,
and admins add the staff, on the Accounts page (admins see it as Staff).

### Hourly restock messages and push

From opening to closing time of a site, every full hour in Manila, its people and the admins hear how many items are to order:
in the bell, and on their phone when they turned that on. The clinic's server needs, in `backend/.env`:

- no `RESTOCK_SENDER=off` line. Every other server on the same database keeps it: the first one to reach an hour sends it.
- a pair of push keys, made once: `node -e "console.log(require('web-push').generateVAPIDKeys())"` into `VAPID_PUBLIC_KEY` and
  `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT=mailto:` with an address of whoever runs the server. A new pair ends every
  subscription. Without them the bell works and push is off.

Push needs https and an outgoing connection to the push services of Google, Apple and Mozilla. A message never names a product.

### Backups

Every night at 02:00 in Manila the clinic's server saves everything Invex knows, photos included, in one encrypted file. A server
that was off at that hour does it when it starts. Each file is read back before it counts. When a night fails, the super admin
gets a message in the bell, and the System page says why; **Back up now** is there too.

**Set it up once**, on the clinic's server, in `backend/.env`:

| Setting | What to put |
|---|---|
| `BACKUP_KEY` | 64 characters that lock the files. Make them once: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. **Keep a copy somewhere else**, on paper or in a password manager: without it nobody can open a backup, not even you. Files made with an older key need that older key. |
| `BACKUP_DIR` | The full path of a folder for the files, like `/Volumes/Backups/invex`. Make it yourself, outside the folder of Invex. Another disk, or a folder that is copied to another place: a backup on the computer that breaks is no backup. |
| `BACKUP_HOUR` | The hour, 0 to 23. Leave the line out for 02:00. Every other server on the same database keeps `BACKUP_HOUR=off`. |
| `BACKUP_KEEP_DAYS` | How many days files are kept, 30 unless set. The newest good one is never deleted. |

The server also needs the PostgreSQL tools `pg_dump` and `pg_restore`, of the same version as the database (`SHOW server_version`;
for 17 on a Mac: `brew install postgresql@17`, and its `bin` folder on the path). Older ones are refused, and so are 17 and newer on
a database older than 17: what they write could not be put back into it. Supabase: use the session pooler (port 5432), not the
transaction pooler (6543), which `pg_dump` cannot use. Then start Invex again, sign in as the super admin and choose
**Back up now**.

**Putting a backup back.** A backup only ever goes into a new, empty database, so trying it out is safe. Do try it once, before
you need it. You need the file (`invex-2027-01-31.dump.enc`), the `BACKUP_KEY` it was made with, and a computer with Invex and
the PostgreSQL tools on it.

1. Stop Invex, so that nobody saves anything while you work. (Only trying it out? Leave it running.)
2. Make an empty database, on the same database server: `createdb -h localhost -U postgres invex_restored`, or the SQL
   `CREATE DATABASE invex_restored`. Use the same database user as Invex does.
   *The database server itself is gone?* Install PostgreSQL or make a new Supabase project, and put its address, user and
   password in `backend/.env`. A new Supabase project already has an empty database called `postgres`: write `DB_NAME=not_yet` in
   `backend/.env` for now, and use `postgres` where these steps say `invex_restored`.
3. Look first. In the folder of Invex: `node scripts/restore-backup.js /Volumes/Backups/invex/invex-2027-01-31.dump.enc invex_restored`.
   It shows the file and the database, and changes nothing.
4. The same line with ` --yes` at the end does it. It checks the whole file before it writes anything, and either everything goes
   in or nothing does. At the end it lists the rows in every table and the pieces in stock at each site: see whether that looks right.
5. In `backend/.env`, set `DB_NAME=invex_restored` (or end the address in `DATABASE_URL` with it) and start Invex again. Sign in and
   look at Stock and Records. What was saved after the backup is not in it; devices that still have records send them.
6. Leave the old database alone until you are sure. Nothing here deletes it.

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
| 026 | The System page and backups: `security_events`, `server_errors`, `push_failures`, `backup_runs`, `users.guide_seen_at`, notifications of the type BACKUP |

To set up an empty database: `pnpm db:migrate:supabase` (it reads `backend/.env`; despite the name it works on any
PostgreSQL). Later migrations are applied one file at a time by whoever owns the shared database.

**019, 020 and 023 each go live together with the code that uses them**: older code reads columns 019 and 023 remove, and calls
the procedures 020 drops. Codes that a product had only at one site are not kept. After 019, never run an older migration again; the script above refuses to.
**021, 022 and 026 go first, then their code**, which reads what they add. Products from before 021 have no photos until an admin adds them.

### Stored procedures

The app calls these through `backend/src/utils/callProcedure.js`. None of them commits; the caller's transaction
does, so a refusal undoes everything.

| Procedure | Used by |
|---|---|
| `sp_transfer_stock` | `POST /api/transfers` |
| `sp_adjust_stock` | `POST /api/adjustments`, an approved write-off |
| `sp_soft_delete_product` | `DELETE /api/products/:id` |

Stock in and stock out are saved in JavaScript (`backend/services/records`), because each line names its lots. So are
undoing a record and the CSV product import (`backend/src/models/stockModel.js`).

### Audit trail

Every insert, update and delete on `products`, `product_barcodes`, `product_stock`, `orders`, `stock_adjustments`, `stock_reviews` and `users`
writes a row to `audit_logs` with the old and new values and who did it. The author is the signed-in user: the backend sets
`app.user_id` for each transaction (`backend/src/utils/transaction.js`, `backend/src/config/db.js`).

## Products, photos and barcodes

- **Two strengths are two products.** Name, strength, form and maker together must be new; `250MG` and `250 mg` count as the
  same, `250` and `250 mg` do not. `backend/src/utils/strength.js` decides, and says "not the same" when it is not sure.
- **Photos.** A new product needs a photo of the front and the back, as JPEG: at most 1280 px and 1.5 MB, with a small copy.
  They are kept in `product_photos` only. The server takes out everything a phone adds, such as the place and the time.
- **Barcodes.** One code belongs to one product. EAN-8, UPC, EAN-13 and ITF-14 forms of one number are the same code, and the
  product number is taken out of a GS1 code. How many are inside a pack is asked at its first scan.
- **Reading the box.** `POST /api/products/read-photos` sends the photos to Groq and answers with what is printed, for
  someone to check. It saves neither the photos nor the answer, only that a reading happened: at most `PHOTO_READS_PER_DAY`.
  When it fails or takes over 8 seconds, the form is filled in by hand.
- The CSV import makes products without photos. A row goes to an existing product only when name and strength agree.

## Records from devices

Stock in and stock out are saved on the device first and sent with `POST /api/sync`, so they work without a connection.

- **Once.** Every record has an id made by the device. The server keeps the first answer in `submissions` and gives it
  again when the record comes back, so sending again is always safe.
- **Never lost.** A record the person can still change (`live`) is refused with a reason. One made earlier is saved as far
  as the stock goes, and an admin gets a review (`stock_reviews`) of what did not match. What cannot be saved at all is
  held, whole, in a review too.
- **The server decides** who made it and at which site, from the session, and corrects the time with the device's clock.
- **Damaged and expired** pieces stay in stock until an admin approves the write-off.

`GET /api/sync/snapshot` is all a device may keep: the products (with their barcodes) and lots of one site, no prices or suppliers. A new kind
of record is a file in `backend/services/records` with `capability`, `validate` and `apply`, registered in its `index.js`.

## Finding a product, undo and shared iPads

- **Scan.** `POST /api/scan/code` finds the product of a barcode. `POST /api/scan/photo` has Groq read a photo of the box and
  compares name and strength with the products (`backend/services/matchService.js`). It names one product only when both are
  certainly the same; otherwise it gives up to three to pick from, or none. For a controlled product only the barcode counts.
  Neither the photo nor what was read is kept.
- **Undo.** `GET /api/records` lists everything that moved stock. `POST /api/records/:kind/:id/undo` puts the pieces back into
  the lots they came from, once. Staff undo their own for 5 minutes, admins anything. What has been used since cannot be
  undone: count it instead. Transfers cannot be undone.
- **Shared iPads.** An admin turns a browser into a device of one site with `POST /api/devices`. It stays signed in until
  an admin removes it, and may call only the routes listed in `backend/middleware/authMiddleware.js`.
- **PIN.** On a shared iPad each record names a person, with their 4-digit PIN encrypted for that record only
  (`backend/src/utils/pinBox.js`; the key comes from `JWT_SECRET`, so a new secret makes waiting PINs unreadable). Five
  wrong ones lock the person for 15 minutes. A record made without a connection is saved even when its PIN is wrong; an
  admin then sees "person not confirmed".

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
| `super_admin` | Adds and disables admins and staff, manages sites and reason codes, sees every site, the reports, the logs and how the server is doing, makes a backup, undoes a record. Moves no stock. |
| `admin` | All inventory work at every site: products, stock, undo, reports, logs. Adds and disables staff. |
| `staff` | Day-to-day stock work and records at their own site |

`backend/src/utils/capabilities.js` is the only place that says what a role may do.

Accounts are disabled, never deleted: the person is signed out everywhere at once, and their records keep their name.
After 5 wrong passwords in 15 minutes an account waits 15 minutes on that network; after 30, the whole network does.
