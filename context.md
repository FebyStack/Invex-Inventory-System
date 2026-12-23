# Invex: system context

What a new teammate (or an AI assistant) needs to work on Invex without re-reading the code. Checked against the repo
on 2026-12-23. Running it, setting it up and the stored procedures: `README.md`. Day-to-day state and decisions:
`PROJECT.md`.

## 1. What it is

Invex is a web-based inventory system for an organisation with several sites. It tracks products, how many of each sit
at each site, batches with expiry dates, stock coming in and going out, adjustments, transfers between sites, and who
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
| Realtime | WebSocket at `/ws` (`ws` package), access token passed as `?token=` |
| Frontend | React, Vite and TypeScript in `frontend/`, built to `frontend/dist` |
| Files | Multer uploads; CSV and Excel import/export with Papaparse and ExcelJS |
| Email | Nodemailer, optional. Without SMTP settings the alerts stay in the app |
| AI | Groq, optional: Ask Invex, the forecast summary, reading the photos of a box |

## 3. How a request travels

1. `backend/src/app.js` lets only `POST /api/auth/login`, `/refresh`, `/logout`, `/api/sync/handover` and
   `GET /api/health` through without an access token. Everything else is 401.
2. `authenticate` reads the session, the person, their role and their site from the database on every request, so a
   change works at once. `req.user` has `id, username, role, location_id, capabilities`.
3. `requireCan('<capability>')` on the route: 403 `NOT_ALLOWED`.
4. The controller validates, then `scopeLocation(req, res, id)` holds staff to their own site: 403
   `LOCATION_FORBIDDEN`. A single record of another site is 404 (`seesSite`).
5. The model runs the SQL. A write that touches several tables runs inside `withTransaction`, the only place that
   says BEGIN and COMMIT.
6. Bodies are at most 100 KB. `/api/sync` and `/api/products` are mounted before the shared parser and sign the person in
   first: 500 KB for records, 6 MB for the three routes that take photos.
7. The answer is `{ success, data }` or `{ success: false, message, code? }`. Throw `HttpError(status, message)` for an
   expected failure.

## 4. Roles

`backend/src/utils/capabilities.js` is the only place that knows roles. Never test a role name anywhere else.

| Capability | staff | admin | super_admin |
| --- | --- | --- | --- |
| `stock.move`: stock in, stock out, adjustments, transfers, stock edits, saying how many are in a pack | own site | yes | no |
| `records.view` | own site | yes | yes |
| `records.undo`: edit or delete an order, delete an adjustment or a transfer | no | yes | yes |
| `reviews.decide`: write-offs, held records and the rest of the review list | no | yes | no |
| `products.edit`: products with their photos and barcodes, reading photos, categories, suppliers, batches, product import | no | yes | no |
| `users.staff`: staff accounts | no | yes | yes |
| `users.admins`: admin accounts, changing a role | no | no | yes |
| `settings.manage`: sites, reason codes, the alert scan | no | no | yes |
| `sites.all` | no | yes | yes |
| `analytics.view`: reports, forecast, money in Ask Invex | no | yes | yes |
| `logs.view`: activity log and audit trail | no | yes | yes |

Staff need `users.location_id`; it is NULL for the others. Nobody can change their own role or disable themselves. The
API never gives `super_admin`: `scripts/setup-clinic.js` makes the only one.

## 5. Sign-in and accounts

- `POST /api/auth/login` (username or email) answers a 15-minute access token and sets the cookie `invex_session`
  (HttpOnly, SameSite=Strict, 30 days, sent to `/api`). `POST /api/auth/refresh` trades the cookie for a new token, or says
  why not: `SESSION_ENDED`, `SESSION_EXPIRED`, `NO_SESSION`. The cookie of an ended session still works for one thing:
  `POST /api/sync/handover` keeps what the device had not sent, for an admin to decide.
- A session ends at sign-out, when the account is disabled, when an admin sets a new password, or from the list of
  signed-in devices. Changing your own password ends your other sessions. Open sockets close with code 4401.
- Wrong passwords are counted in `invex.sign_in_tries`: 5 in 15 minutes for one account from one address, 30 for all
  accounts from one address. Then 429 `TOO_MANY_TRIES` for 15 minutes. The address is right only when `TRUST_PROXY`
  matches the number of proxies in front of the server.
- There is no sign-up. Accounts are disabled (`users.disabled_at`), never deleted.
- Passwords need 12 characters or more, with upper case, lower case and a number.

## 6. Database

| Table | Holds |
| --- | --- |
| `users`, `sessions`, `sign_in_tries` | accounts, signed-in devices, wrong passwords |
| `locations` | the sites: `name`, `code` (unique) |
| `categories`, `suppliers`, `reason_codes` | lists that products, orders and adjustments point at |
| `products` | `name`, `strength`, `form`, `maker` (together unique), `sku` (unique; the app calls it Code), `unit_price`, `reorder_level`, `track_expiry`, `is_controlled` (scan the barcode to take it out), `front_text` and `back_text` (what was read from the photos) |
| `product_photos` | front and back, each as a JPEG with a small copy. The only place a photo is kept |
| `product_barcodes` | `code` (unique; 14 digits for a product number), `pack_size` (NULL: not asked yet) |
| `photo_reads` | one row per photo reading, for the daily limit: who, when, how it ended. Nothing of the photo |
| `product_stock` | quantity of one product at one site, never below 0. No row: never stocked there |
| `product_batches` | batches with an expiry date, per product and site |
| `orders`, `order_items` | saved stock ins and stock outs, one line per lot (older rows can be transfers). `short_quantity`: pieces taken that Invex did not have |
| `stock_reviews` | what an admin has to look at: write-offs, held records, and records that did not match the stock |
| `stock_adjustments` | corrections, each with a reason code |
| `location_transfer_logs` | transfers |
| `submissions` | one row per saved form or device record, so sending it twice moves the stock once. `result`: the first answer to a device record |
| `activity_logs` | what people did, written by the API |
| `audit_logs` | old and new row as JSON, written only by triggers |
| `notifications` | low-stock and expiry alerts, each for one site |
| `ask_history`, `forecast_summaries` | Ask Invex questions, saved summaries |

Triggers write the audit trail, stamp `deleted_at`, and refuse a row that points at something deleted. The views named
`ask_v_*` are the only thing Ask Invex's own database login may read.

## 7. Business rules

- **Stock never goes below zero.** The column has a CHECK, and stock rows are locked in product order before a change.
- **One code per product**, the same at every site. Without one, a new product gets the next free `P-00001`.
- **Strengths are never mixed up.** `backend/src/utils/strength.js` is the only judge of "the same strength"; unsure means no.
  Wherever only a name is shown it is `invex.fn_product_label(name, strength)`.
- **Barcodes** go through `parseCode` (`backend/src/utils/barcode.js`), when saved and when looked up. Deleting a product frees its codes.
- **What the AI reads is a suggestion.** `readBox` (`backend/services/photoReadService.js`) checks every field, saves nothing
  but the count, and answers within 8 seconds or says why not. It never stops anyone.
- **Batches follow the stock.** Stock out takes the lot that expires first and never an expired one, unless the record was
  made offline: then it is saved and an admin looks at it. A product that does not track expiry is never blocked by a date.
- **Stock in and stock out** come only through `POST /api/sync` (`backend/services/syncService.js`): saved once, never lost,
  person and site from the session. `live` records can be refused; earlier ones are saved with a review, or held.
- **Write-offs.** Pieces reported damaged or expired stay in stock until an admin approves; then a stock adjustment takes
  them out. An admin's own are approved at once.
- **On the device** (`frontend/src/lib/offline/sync.ts`) records wait on an iPhone or iPad only in Invex on the Home Screen, not in the browser.
  There a list is kept with its id (`unanswered.ts`) from before it is sent until somebody was told what became of it, and
  nothing else is saved before `POST /api/sync/settle` said whether Invex has it. If it has not, that id is closed for good.
  Every page that saves a list does it through `useSaveList.ts`.
- **Transfers** happen two ways: `POST /api/transfers` and an adjustment of type TRANSFER.
  Staff can send only from their own site.
- **Adjustments** need a reason code whose type is `BOTH` or equals the adjustment type.
- **Soft delete.** `DELETE` sets `is_deleted`; undoing an order, a transfer or an adjustment puts the stock back.
- **Alerts.** A scan runs every 15 minutes and after each stock write. It compares each product at each site with its
  `reorder_level`, and finds batches that expire within 7 days. Staff get the alerts of their own site.

## 8. API

`backend/src/openapi.js` lists every endpoint with the capability it needs. Open it at `/api-docs` when the server runs
with `NODE_ENV=development`. `database/tests/access.test.js` checks every route against every role.

## 9. Conventions

- Branch, then a pull request into `main`; Febriel reviews.
- SQL objects are always written with the schema: `invex.products`. New names use `fn_`, `sp_`, `trg_`, `vw_`.
- Never edit an applied migration; add the next one. Each can run twice without error, but after 019 no older one may
  run again. Apply with `psql -v ON_ERROR_STOP=1 -d <database> -f database/migrations/<file>.sql`.
- Tests are in `database/tests` (`pnpm test`). They build their own local database and never touch Supabase.
