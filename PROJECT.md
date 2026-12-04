# Invex — Inventory Management System

Web-based inventory system. Built May 2026 as a team project for Information Management; from 2026-11-23 it is
being extended for the Advanced Database Systems final project (proposal due 2026-11-27, defense 2026-12-07 per the
template's sample calendar, unconfirmed).

- Plan and task split: https://claude.ai/artifact/J7QWaBUSfGxz59D1NckEdb (team doc);
  archive copy `~/Obsidian/Astro/Claude Code/Invex Advanced Database Project Plan.md`.
- Day-by-day steps per role (Nov 23 to Dec 7): second tab of the team doc;
  archive copy `~/Obsidian/Astro/Claude Code/Invex 2-Week Step-by-Step Plan.md`.
- GitHub: `FebyStack/Invex-Inventory-System`, branch `main`.

## Run

```
pnpm install         # root + frontend/ (pnpm workspace); the project uses pnpm since 2026-12-01
pnpm --dir frontend build   # React app → frontend/dist, which server.js serves
pnpm start           # node server.js, port 3000 (PORT in backend/.env)
pnpm --dir frontend dev     # Vite on :5173, proxies /api and /ws to :3000
INVEX_PASS=<admin password> ./scripts/smoke-test.sh   # needs curl + jq, server running
pnpm test            # database tests (node:test); needs local Postgres + psql, no server
```

`pnpm test` drops and rebuilds `invex_test` from `database/database.sql` + every migration on each run, seeds its
own rows (`database/tests/setup.js`), and refuses any non-local host, so it never touches Supabase or `inventory_db`.
Defaults are macOS (`/tmp` socket, user `postgres`); elsewhere set `TEST_DB_HOST=localhost TEST_DB_PASSWORD=...`.

Safe test run without touching real data (verified 2026-11-25): copy the database
(`createdb -U postgres invex_smoke && pg_dump -U postgres -d inventory_db --no-owner --no-privileges | psql -U postgres -d invex_smoke`),
start a second server on it (`PORT=3100 DB_NAME=invex_smoke NOTIF_SCAN_INTERVAL_MS=0 node server.js`; env vars beat
`backend/.env`), register a user, promote it to `super_admin` in SQL, then
`INVEX_URL=http://localhost:3100 INVEX_USER=<user> INVEX_PASS=<pw> ./scripts/smoke-test.sh`. Drop `invex_smoke` after.
Since 2026-11-27 `backend/.env` points at Supabase, so `DB_NAME` alone is NOT enough: start the test server with
`PORT=3100 DB_HOST=/tmp DB_PORT=5432 DB_NAME=invex_smoke DB_USER=postgres DB_SSL=false DB_SSL_CA= SUPABASE_URL= SUPABASE_SECRET_KEY= NOTIF_SCAN_INTERVAL_MS=0 JWT_SECRET=<random 64 hex> node server.js`
(`/tmp` is the local Postgres socket, no password needed; the empty `SUPABASE_*` keep the test scripts on JWT sign-in). Three checks to run on it: `scripts/smoke-test.sh` (39),
`node scripts/run-postman.js` (96, `INVEX_URL=http://localhost:3100/api` plus `INVEX_USER`/`INVEX_PASS` and
`INVEX_STAFF_PASS`/`INVEX_STAFF_PASS_NEW`/`INVEX_USER_PASS`, any policy-valid throwaway values; see `.env.example`), and
`node scripts/stock-behaviour-check.js` (64 steps; run before and after a change to stock code and diff the output).

Database: PostgreSQL, schema `invex`. From 2026-11-27 the team uses one shared Supabase database (`invex-sg`, see State;
setup in `docs/TEAM-SETUP.md`); Febriel's old local database is `inventory_db` (user `postgres`). Whole-system description: `context.md`. Config in `backend/.env` (gitignored): `PORT`, `NODE_ENV`,
`DB_*`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `UPLOAD_DIR`, `MAX_FILE_SIZE`. Fresh setup: restore the team's
pgAdmin script (schema + data, not committed). Building from `database/database.sql` + every file in
`database/migrations/` (including `004b`) gives the same schema, with "already exists" noise from `database.sql`.

## Stock forecast

The Forecast page uses outbound order history to estimate daily usage, run-out dates, and reorder quantities by product and location. It requires migration `database/migrations/010_forecast.sql` and supports 7, 14, 30, 60, and 90 days. AI summaries are optional and use the server-side Groq key. CSV and Excel exports use the same location scope as the page. The demo history script accepts an explicit local database and leaves stock quantities unchanged. "Today" and order days are Asia/Manila dates
in SQL and in the Groq prompt; `trend` is NULL until a product has 28 days of OUT history. The summary model is
`GROQ_FORECAST_MODEL` (falls back to `GROQ_MODEL`, then `openai/gpt-oss-120b`; Groq retired `llama-3.3-70b-versatile`) through `backend/services/groqClient.js`.
Demo history on a local copy only: `DB_HOST=/tmp DB_NAME=<copy> node scripts/seed-demo-history.js [--clear]`.
010 is unapplied on Supabase `invex-sg` (apply only when Febriel says so).

## Architecture (and why)

- **One Node process** (`server.js`) serves the Express API under `/api` and the built React app (`frontend/dist`,
  SPA fallback), plus a WebSocket at `/ws` for notification pushes.
- **Backend**: `backend/routes` → `backend/controllers` → `backend/models` → `pg` pool (`backend/src/config/db.js`,
  `search_path=invex`).
- **Sign-in, two modes** (`backend/middleware/authMiddleware.js` `resolveToken`, used by HTTP and `/ws`): with
  `SUPABASE_URL` + `SUPABASE_SECRET_KEY` set, Supabase Auth holds passwords and issues tokens (refresh via
  `POST /api/auth/refresh`); without them, the backend's own JWT (local dev, test scripts). Supabase accounts link to
  `invex.users` by `app_metadata.invex_user_id` (server-only), never by email: `users.email` is nullable and not unique.
  Role and location are read from `invex.users` on every Supabase request. A Supabase account with no linked active
  row gets 403 `NO_PROFILE`. **Public sign-up is open** (closed 2026-12-01 by PR #10, reopened
  2026-12-02 by Febriel): a self-registered account is staff with no location, so the super admin assigning a location
  is the approval step. Known gap: no email confirmation, so someone can register with a coworker's email and block
  them; admins check who a waiting user is before assigning. Register and admin create insert the row, then `admin.createUser` (already confirmed; refuses an email Supabase already has) and
  deletes the new row if that fails; no DB connection is held during Supabase calls. Admin edits sync password/email
  after saving (idempotent; "Save again to retry" on failure); admin delete removes the sign-in. Supabase down, slow
  (10 s timeout) or rate-limiting answers 503 and never signs anyone out (`backend/services/supabaseAuthService.js`). Existing users move with `pnpm users:import:supabase`
  (`scripts/import-users-to-supabase.js`: copies the bcrypt hash, so passwords stay the same; `--dry-run` first; safe
  to re-run; users with no email are skipped and cannot sign in until they get one).
- **No location, no inventory**: `backend/src/app.js` puts `authenticate` + `requireAssignedLocation` in front of every
  `/api` route except `/api/auth` and `/api/health`, so staff/sub-admins without a location get 403
  `NO_LOCATION_ASSIGNMENT`. Such users come from self-registration and from imported old accounts; the
  Users page flags them ("No location" / Assign).
- **Transactions**: only `withTransaction(work)` in `backend/src/utils/transaction.js` issues BEGIN/COMMIT/ROLLBACK.
  Controllers validate and send 4xx replies first, then call it; inside, stop early with `throw new HttpError(status, message)`
  (the error handler replies `{ success: false, message }`, no stack). Never call `res` or use the shared pool inside it.
  Why: hand-written transactions leaked an open one (`set-stock` 403) and held a connection during validation; the
  Supabase pool is 3. `callProcedure.js` builds on it.
- **Stock movements**: `stockModel.MOVEMENTS` is the one table of what IN / OUT / INCREASE / DECREASE / TRANSFER do to
  stock; `stockModel.applyMovement(client, type, { productId, from, to, qty }, { reverse })` applies or undoes one.
  Mirror this table when writing the PL/pgSQL procedures.
- **Batches follow stock** (2026-12-04): for `track_expiry` products, `applyMovement` (optional `batch: { id }` hint)
  calls `stockModel.syncBatches` after the stock UPDATE, so non-deleted batches at a location sum to its stock. Add:
  hinted batch → INIT → earliest expiry → new `INIT-<sku>` copying the earliest INIT expiry → skip. Remove: hint first,
  then first-expiring-first, clamped at 0 (never an error). TRANSFER keeps batch numbers. Untracked products: only an explicitly named batch moves, else batches
  untouched. `invex.vw_batch_drift` lists what is out of step; `014_batch_backfill.sql` closes the old gap (Supabase
  runbook `~/Desktop/Invex/supabase-014.sql`, not applied as of 2026-12-04).
- **Notification scans**: stock writes call `notificationService.requestScan()` (never throws). `runScan` runs one scan
  at a time and queues at most one rerun.
- **Frontend**: React + Vite + TypeScript in `frontend/src` (Leo, 2026-11-30; the old HTML pages are kept untouched in
  `frontend-legacy/`). Token, refresh token and user live in `sessionStorage` (`src/lib/session.ts`). Every call goes
  through `src/lib/api.ts`: a 401 `TOKEN_*`/`AUTH_FAILED` refreshes once (one refresh at a time) and retries, else ends
  the session; 403 `NO_LOCATION_ASSIGNMENT` raises the blocking pop-up (`src/components/NoLocationDialog.tsx`, shown
  by `AppLayout` with the page unmounted and the layout `inert`; Check again re-reads `/api/auth/me`).
  `src/pages/UsersPage.tsx` (super admins) creates, edits, assigns locations to and deletes users. Every other page is
  a React port of its `frontend-legacy` page with the same features (2026-12-01, PR #11); shared pieces are
  `src/components/Modal.tsx` (Modal/ConfirmDialog/ErrorText), `src/lib/useLoad.ts` (drops stale responses),
  `src/lib/download.ts` (exports send the token) and role helpers in `src/lib/session.ts`. The notifications bell
  (`src/components/NotificationsBell.tsx`) uses `/ws?token=` plus a 5-minute poll. The Vite build puts every stylesheet in one bundle, so page styles must
  be scoped: `login.css`/`register.css` rules sit under `.auth-page` (unscoped, their `.btn`, `h1` and `.form-group`
  restyled the whole app).
- **Soft deletes everywhere**: `is_deleted` + `deleted_at`, set by `trg_*_soft_delete` triggers; `active_*` views hide
  deleted rows.
- **Notifications**: `backend/services/notificationService.js` scans every 15 minutes for low stock and expiring
  batches; SMTP email is optional.

## State on 2026-11-23

- Role work since 2026-05-20 (pushed to main 2026-11-27 in 4976f95): 34 modified files, `backend/src/utils/locationScope.js`
  and `database/migrations/004_user_roles.sql` (roles become `super_admin` / `sub_admin` / `staff`, non-super users
  scoped to `users.location_id`). Not on GitHub. 004 is applied to `inventory_db` (verified 2026-11-23).
- 2026-11-23: nine update/delete routes (products, orders, adjustments, transfers, all batch writes)
  locked to `super_admin` as a stopgap for the missing per-location check; checked with all three roles.
  `database/migrations/004b_transfer_adjustments.sql` added and run on `inventory_db` (no change there).
- Database objects today: 14 tables, 16 triggers, 9 views, 7 trigger functions; no callable functions, no stored
  procedures. Transactions are `BEGIN`/`COMMIT`/`ROLLBACK` in six controllers.
- Next migrations are reserved by the plan: `005_audit_logs`, `006_functions`, `007_procedures`, `008_triggers`,
  `009_views`.
- 2026-11-27: proposal diagrams in `docs/diagrams/` (System Architecture, Use Case, DFD context + level 1,
  Hierarchical IPO, ERD; HTML + 2x PNG). Generated by `docs/diagrams/src/build_diagrams.py` (architecture + the
  7-requirement strip), `build_use_case.py`, `build_dfd_ipo.py` and `build_erd.py` (ERD schema text was read from `inventory_db` on 2026-11-27; re-read it if the schema changes); edit
  those, not the HTML, then `python3 docs/diagrams/src/export_png.py` (headless Chrome; Playwright is not installed).
  Planned Advanced DB objects are drawn dashed with a NEW tag.
- 2026-11-27: proposal in `docs/proposal/` (`Invex_Final_Project_Proposal.docx` + PDF), built from the course template by
  `python3 docs/proposal/build_proposal.py <template.docx>`; plain tables, all 7 figures embedded. Views requirement is
  met by counting the 9 existing views + 3 new (team decision). Cover details are now in
  `cover()`; screenshots done (see below). Diagrams + proposal committed and pushed to main as 46a304e.
- 2026-11-27: proposal has a JRMSU-style cover page (`cover()` in build_proposal.py; logos in `docs/proposal/assets/`,
  cropped from a screenshot, low-res). 29 pages. Word asks "Grant File Access" the first time it writes the PDF.
- 2026-11-27: proposal 8.4 and 9.2 now embed 14 screenshots from `docs/proposal/screenshots/` (36 pages). Template:
  `~/Downloads/Advanced_Database_Systems_Final_Project_Proposal_Template.docx`. API shots are a Postman-style render
  of real responses (Febriel chose that over driving Postman.app): `node docs/proposal/screenshots/src/capture_api.js`;
  pages: `capture_gui.js` (headless Chrome over DevTools, dark theme by default; INVEX_THEME=light to switch); both need INVEX_URL/USER/PASS and a server on
  a COPY of the database (they add an order, a transfer and a deleted product). Captions describe the current system;
  the text says procedure versions get retaken Dec 3. Audit Trail is a wireframe (`src/audit-trail-wireframe.html`);
  `GET /api/audit-logs` is still a placeholder. Delete refused-with-stock (400) does not exist yet.
  PDF export: open the docx in Word via osascript, `save as active document ... file format format PDF`.
- 2026-11-27: team moves to one shared Supabase database (decision: schema + current data, switch now). Guide:
  `docs/supabase-setup.md`; one-time copy: `scripts/supabase-push.sh`; backend reads DB_SSL / DB_SSL_CA /
  DB_POOL_MAX (`backend/.env.example`). Use the Session pooler (port 5432), never the transaction pooler.
  Only Febriel runs the alert scanner; others set NOTIF_SCAN_INTERVAL_MS=0 (0 now really disables it; before
  this fix env.js turned 0 into 15 minutes). Project created
  2026-11-27: `invex-sg`, ref `usnbvoxklowgfhanhjrr`, Singapore (ap-southeast-1), empty. The first project
  `Invex-Inventory-System` (Tokyo, ref `nmtnmafpfoirmrdopukk`) was empty and is paused; delete it in the dashboard
  (the MCP has no delete). Free plan allows 2 active projects (Portfolio + invex-sg). Pushed 2026-11-27 with
  `scripts/supabase-push.sh`; verified identical to local `inventory_db` (row counts + md5 of every table, 14 sequences,
  7 functions, 9 views, 16 triggers, 53 indexes, 65 constraints). `anon`/`authenticated` have no access to schema invex.
  Pooler URL: percent-encode the password (or build it with `read -rs` + python `urllib.parse.quote`).
- 2026-11-27 (later): `.gitignore` hardened (`.env`, `.env.*` except the two `.env.example`, `*.pem/*.key/*.p12`, dumps
  `invex_supabase_*.sql`/`*.dump`/`*.backup`; checked with `git check-ignore`). CA cert saved as
  `backend/certs/supabase-ca.crt` (Supabase Root 2021 CA, valid to 2031-04-26; TLS handshake to the pooler verified,
  hostname OK; it is public, commit it). Febriel's `backend/.env` now points at `invex-sg` (old local `inventory_db`
  settings kept commented in the file), `DB_PASSWORD` left blank for Febriel to fill. Member guide:
  `docs/TEAM-SETUP.md` (`docs/supabase-setup.md` is now the admin notes). Read-only check passed 2026-11-27 with
  Febriel's password (not equal to any password in git history): through `db.js` 19 users, 26 products,
  `search_path` = `invex, public`; laptop→pooler is TLSv1.3, cert `*.pooler.supabase.com` verified against our CA
  (`pg_stat_ssl` shows false because it sees the pooler→Postgres hop). `node server.js` logged "Connected",
  `GET /api/health` 200, `/` 200, `/api/products` without token 401 (test run used `NOTIF_SCAN_INTERVAL_MS=0` so it wrote
  nothing). pg warns "client.query() when the client is already executing a query" from the unawaited
  `SET search_path` in `db.js` `pool.on('connect')`: harmless now, breaks in pg@9. All of this (and the role work)
  pushed to main 2026-11-27 (rewritten as 4976f95 without docs/ or a Claude co-author; force-pushed), after a clean export of the exact tree (`npm ci`, `.env.example` + password)
  passed against Supabase: every GET 200 as super_admin. Staff get 403 "no location assigned": on Supabase none of
  the 13 staff (7 soft-deleted) or 6 super_admins has `location_id`, so a super_admin must assign locations before
  staff can use products/orders/reports. npm 11 skips bcrypt's install script; its prebuilt binary still loads.
  Not done yet: send the password privately to Leo/Aaron/Lev, delete the empty Tokyo project in the dashboard.
  Left untracked on purpose: older duplicates `docs/Invex_Advanced_Database_Systems_Proposal.{docx,pdf}`,
  `docs/Invex_Proposal_Diagrams.zip`.

- `docs/` is never pushed (Febriel, 2026-11-27): it is gitignored and lives only on Febriel's disk. Teammates get
  `docs/TEAM-SETUP.md` privately. The earlier docs commit 46a304e was dropped from main. Commits never credit Claude.
- 2026-11-27 (state machines + dead code, on branch `febriel`, merged into main 2026-11-27 as a3d7d3d, PR #4): the 10 hand-written transactions in 6 controllers now go
  through `withTransaction`; stock effects go through `stockModel.applyMovement`; scanner is single-flight; session end
  is one function; the bell refetches after its socket reconnects. Checked on a local copy: 62 of 64 snapshot steps
  identical before/after, the 2 that differ are intended (`order_type` outside IN/OUT/TRANSFER is now 400 instead of a
  500 from the CHECK constraint; `set-stock` 403 no longer leaves an open transaction), smoke 39/39, Postman 96/96,
  browser check of login, logout, wrong-password 401 and rejected-token redirect. `scripts/stock-behaviour-check.js`
  was parameterized after that run and only syntax-checked since. Teammates need `npm install` after pulling (4
  packages removed). Not tested against Supabase.
- 2026-11-29 (merged into main: `callProcedure.js` as PR #5 f2eb40e, the rest as PR #6 f7837bb): `database/migrations/007_procedures.sql`
  (all 5 procedures) and `backend/src/utils/callProcedure.js` written test-first; 26 tests in `database/tests/` pass
  (`npm test`). `sp_transfer_stock` is token-identical to proposal 5.4. `callProcedure` throws `HttpError`: P0001 and
  CHECK (23514) → 400, foreign key (23503) → 409. `sp_process_stock_out` checks stock inline (`WHERE quantity >= n`)
  because Aaron's `006_functions` is not on main; swap in `fn_validate_stock_out` at the TODO when it lands (tests
  unchanged). Audit `changed_by` tests wait for Leo's `005_audit_logs` (also not on main). 007 applied to
  `inventory_db` 2026-11-29 (a transfer checked inside BEGIN/ROLLBACK) and to Supabase `invex-sg` the same day
  (MCP `execute_sql`, one transaction; source md5 of all 5 identical to `inventory_db`; not SECURITY DEFINER;
  anon/authenticated still have no USAGE on `invex`). Security advisor: "Function Search Path Mutable" WARN on the
  5 procedures and the 7 older trigger functions; low risk (invoker rights, every object schema-qualified); fix
  would be `SET search_path = ''` in a new migration. No controller calls the procedures yet.
  Local `main` is stale (1841af4) and a remote named `main` also exists, so plain `main` is ambiguous: use
  `origin/main`.

- 2026-11-29 (forecasting, designed and planned, **nothing built**): a Forecast page with usage per day, days left,
  run-out date and suggested reorder per product and location, plus a Groq-written summary on request. Design
  (approved): `docs/superpowers/specs/2026-11-29-ai-forecasting-design.md`; plan (7 tasks):
  `docs/superpowers/plans/2026-11-29-ai-forecasting.md`; copies in Obsidian as `Invex AI Forecasting Design` and
  `Invex AI Forecasting Implementation Plan`. Migration will be `010_forecast.sql`. Waiting on: PR 7 merged, Febriel's
  free Groq key in `backend/.env` (`GROQ_API_KEY`), and a choice of how to run the plan. The proposal's Limitations
  line ("No demand forecasting") is Febriel's to change.

## Secrets in git history (found 2026-11-27, not rewritten)

The repo `FebyStack/Invex-Inventory-System` is **public**. `backend/.env` was committed in c65faa5 through 9864ddc and
removed in a1305bd (all on origin/main), so the old files are readable in history: local `postgres` password and
`JWT_SECRET`. The password and JWT secret in 9864ddc match the current local `backend/.env`. Nothing else tracked
holds a secret (grep of tracked files: only env-var names). To do: never reuse the local postgres password for
Supabase; rotate `JWT_SECRET` (and the local postgres password) and treat the old values as public. Rewriting
history was not done. 2026-11-30: literal passwords also sat in the Postman YAML collections (`postman/collections/…`,
`postman/postman/collections/…`, incl. the admin login) and three negative checks in `scripts/smoke-test.sh`; the
YAMLs now use `{{adminPassword}}`/`{{staffPassword}}`/`{{userPassword}}` (template: `postman/environments/Invex.example.yaml`),
the smoke test generates throwaway values per run. Old values stay in history: rotate the admin password and treat
the test-account ones as public. `backend/.DS_Store` and `frontend/.DS_Store` are still tracked (harmless; `git rm --cached` when convenient).

## Known rough edges

- Test status 2026-11-25: smoke test 39/39 on a copy of `inventory_db` (after fixing its stale `role=admin` check);
  orders IN/OUT/TRANSFER, adjustments (incl. UI TRANSFER), `/api/transfers`, insufficient-stock rollback and
  sub_admin/staff location limits all behave; 19 pages and their assets load. A fresh build from repo files + an
  `npm ci` clean copy also starts and passes everything except checks that need products (fresh DB has no data).
- `004b_transfer_adjustments.sql` now also inserts the reason codes `RECEIVE`, `TRANSFER`, `MANUAL_EDIT`, so a fresh
  build from the repo matches `inventory_db` in schema and reason codes (verified 2026-11-25). Only difference left:
  the live `active_categories` view predates `categories.color`; a fresh build's view includes it.
- `backend/node_modules` is an untracked leftover; Node resolves packages from it first. Same versions as root
  except `ws`/`nodemailer` (root only). Harmless, but teammates only get root `node_modules`.
- `database/database.sql` is three versions pasted together: 22 "already exists" errors on an empty database, still
  finishes. Built from the files, the database lacks `stock_adjustments.to_location_id`, `TRANSFER` in two CHECKs and
  four indexes that the live database has; `004b_transfer_adjustments.sql` adds them. Cleaning `database.sql` itself is
  Leo's task (Nov 25).
- UI transfers go through `POST /api/adjustments` (type TRANSFER); no page calls `/api/transfers`.
- Removed 2026-11-27 (nothing required them): the five empty files in `backend/models/utils/`, the unused duplicate
  `backend/middleware/uploadMiddleware.js` (routes use `backend/src/middleware/`), `frontend/js/api.js`, `utils.js`,
  `auth.js`, the empty `frontend/public/product-form.html`, and the packages `animejs`, `bcryptjs`, `csv-parser`, `xlsx`.
  The folder split `backend/` vs `backend/src/` itself stays until after the defense.
- Exported but never called: `categoryModel.DEFAULT_COLOR`, `orderModel.getOrderItems`, `stockModel.getStockByLocation`,
  `passwordPolicy.MIN_LENGTH`, `notificationService.stop`, `realtimeService.clientCount`. Left in place.
- Still implicit (found 2026-11-27, not changed): the import page's steps (file chosen → parsed → review → saved) and
  the add/edit/delete modal modes are tracked by DOM visibility plus loose variables per page; batch status
  (expired / expiring) is derived separately in `batches.js`, `reports.js`, `notificationService.js` and `reportModel.js`
  with different day limits (2, 7, 30). No README. Automated tests: `pnpm test` (database only) plus the three scripts above.
- `DELETE /api/adjustments/:id` answers 500 when the stock can no longer be reversed (orders answer 400).
  `POST /api/locations/import-stock` with an unknown location and `POST /api/products` with an unknown category answer
  500 from the foreign key.
- `JWT_SECRET` (32+ characters) is required when Supabase Auth is not configured: servers without `SUPABASE_URL` +
  `SUPABASE_SECRET_KEY` refuse to start without it (no default since 2026-12-04). Tests set a random one in
  `database/tests/env.js`; a local test server needs `JWT_SECRET=<random 64 hex>` on its command line.

## Decisions

- 2026-11-23: team is Febriel (procedures, PM), Leo (schema, audit, triggers, views), Aaron (functions, API), Lev
  (diagrams, proposal, frontend, QA). Procedures do not generate location SKUs; the API calls `ensureLocationSku`
  in the same transaction before `CALL` (`backend/src/utils/callProcedure.js`, planned).
- 2026-11-23: moved from `~/Desktop/Invex` to `~/Developer/Invex` because iCloud kept offloading the Desktop copy.
- 2026-11-23: for the Advanced Database project only the five stock operations move into PL/pgSQL procedures; audit
  goes to a new trigger-written `audit_logs` table and `activity_logs` stays for app events. Reasons are in the plan.
- 2026-11-29: forecasting counts only OUT orders as demand (not adjustments, transfers or Products-page edits); the
  maths lives in the database (function + view), Groq's free tier only writes the summary text, and demo history is
  seeded into a local copy only, never Supabase. No Anthropic API key or paid usage.

- 2026-12-01: Leo's React frontend + Supabase Auth (PR #8, branch `leo`) is kept; Febriel chose to finish Supabase
  Auth rather than fall back to the JWT login, and to import existing users into Supabase. Fixes live on branch
  `leo-fixes` (PR into `leo`): pool export, no super_admin fallback, id-based account link, safe register, refresh,
  `/ws`, change password, admin user sync, server-side location gate, no-location pop-up, pnpm workspace.

- 2026-12-02: Ask Invex answers in layers: phrase rules, then a fixed query checked by a review call, then
  `query_data` (Groq writes one SELECT over the `invex.ask_v_*` views, a second call reviews it, `askSql.validateSql`
  checks it, it runs as `invex_ask_reader` in a READ ONLY transaction with a 3 s timeout), then `general_help` (a
  free answer from `backend/services/askHelpGuide.md`, no data). Money views return rows for super admins only.
  The reader role is only a hard wall while no function call gets through: the app login can `SET ROLE` back via
  `set_config('role', ...)`, so validation allow-lists functions and runSql re-checks role and scope after the query.
  Migration 012 (also `~/Desktop/Invex/supabase-012.sql`) must be run on Supabase by Febriel.

last Claude session: 2026-12-02 (ask-overlay-tweaks: Ask layers 3 and 4, migration 012)
