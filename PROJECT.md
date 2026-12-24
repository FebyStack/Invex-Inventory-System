# Invex — Inventory Management System

Web-based inventory system. Built May 2026 as a team project for Information Management; from 2026-11-23 it is
being extended for the Advanced Database Systems final project (proposal due 2026-11-27, defense 2026-12-07 per the
template's sample calendar, unconfirmed).

- Plan and task split: https://claude.ai/artifact/J7QWaBUSfGxz59D1NckEdb (team doc);
  archive copy `~/Obsidian/Astro/Claude Code/Invex Advanced Database Project Plan.md`.
- Day-by-day steps per role (Nov 23 to Dec 7): second tab of the team doc;
  archive copy `~/Obsidian/Astro/Claude Code/Invex 2-Week Step-by-Step Plan.md`.
- GitHub: `FebyStack/Invex-Inventory-System`, branch `main`.
- Sidebar (2026-12-07, branch `sidebar-cleanup`): nav grouped Catalog / Operations / Insights / Data / Admin, one
  outline icon set, theme + Profile + Log out in a menu on the user card. Activity Log + Audit Logs are one `/logs`
  page with tabs (`?tab=audit`); `/activity-log` and `/audit-logs` redirect there. The Admin group shows for super_admin
  only, matching the route guard. UI audit of the other pages: `~/Obsidian/Astro/Claude Code/Invex UI-UX Audit 2026-12-07.md`.
- UI audit P1 fixes (2026-12-07, branch `ui-audit-fixes`, stacked on `sidebar-cleanup`): text tokens `--fg-3`/`--fg-4`
  and `--warning` pass 4.5:1 in both themes; 12px text floor (11px allowed only for uppercase labels); expiry shows
  "Expired / Nd left" beside the color; failed loads show `ErrorText` with Try again (`lib/api.ts friendlyError`);
  empty chart/donut states; Orders and Reports movement log paginate 50/page via `components/Pager.tsx`; the Orders
  explainer is a collapsed `<details>`. Dashboard has a ghost-reveal entrance (`dashboard.css`, off under reduced
  motion). Forecast header controls reserve room for the Ask button (`ask.css`). PR #25. P2 items in the audit note
  are still open.
- Input safety (2026-12-23, branch `security-quick-fixes`): `backend/middleware/siteIds.js` reads every site number in a
  body or query one way before any route (400 `INVALID_SITE` for anything but digits); exported CSV text never runs as a
  formula (`csvHelper.toCSV`). Tests: `database/tests/inputSafety.test.js`.
  A database connection that drops while in use fails that request only and no longer ends the server (`db.js`,
  `askSql.js`). Test: `database/tests/connectionDrop.test.js`.
  Neither does a broken live-update connection (`realtimeService.js`, test `liveConnection.test.js`). One transfer opens
  by its number only for the locations it touches. Locations, orders, adjustments and batches are still open to every role.
- System documentation (Claude doc, written 2026-12-04 from `origin/main` ad4238d):
  https://claude.ai/artifact/72csnaHWdmLS5XvEb7P6bB
- Codebase map (Floorplan plugin, `floorplan/`, not in git): open locally with `node floorplan/serve.mjs`.
  Team copy: https://claude.ai/artifact/PiErMUuFGRgSzGkREoY871 (a snapshot; to refresh, update the floorplan,
  run its `build.mjs --artifact`, and republish `floorplan/artifact.html` to that URL with `capabilities: {"sample": {}}`).

## Run

```
pnpm install         # root + frontend/ (pnpm workspace); the project uses pnpm since 2026-12-01
pnpm --dir frontend build   # React app → frontend/dist, which server.js serves
pnpm start           # node server.js, port 3000 (PORT in backend/.env)
pnpm --dir frontend dev     # Vite on :5173, proxies /api and /ws to :3000
INVEX_USER=<admin> INVEX_PASS=<password> ./scripts/smoke-test.sh   # needs curl + jq, server running
pnpm test            # database tests (node:test); needs local Postgres + psql, no server
```

`pnpm test` drops and rebuilds `invex_test` from `database/database.sql` + every migration on each run, seeds its
own rows (`database/tests/setup.js`; `TEST_DB_NAME=invex_test_<x>` gives parallel runs their own database), and refuses any non-local host, so it never touches Supabase or `inventory_db`.
Defaults are macOS (`/tmp` socket, user `postgres`); elsewhere set `TEST_DB_HOST=localhost TEST_DB_PASSWORD=...`.

Safe test run without touching real data (verified 2026-11-25): copy the database
(`createdb -U postgres invex_smoke && pg_dump -U postgres -d inventory_db --no-owner --no-privileges | psql -U postgres -d invex_smoke`),
start a second server on it (`PORT=3100 DB_NAME=invex_smoke NOTIF_SCAN_INTERVAL_MS=0 node server.js`; env vars beat
`backend/.env`), create the super admin with `SETUP_PASSWORD=<pw> node scripts/setup-clinic.js --yes` (same overrides), then
`INVEX_URL=http://localhost:3100 INVEX_USER=<user> INVEX_PASS=<pw> ./scripts/smoke-test.sh`. Drop `invex_smoke` after.
Since 2026-11-27 `backend/.env` points at Supabase, so `DB_NAME` alone is NOT enough: start the test server with
`PORT=3100 DB_HOST=/tmp DB_PORT=5432 DB_NAME=invex_smoke DB_USER=postgres DB_SSL=false DB_SSL_CA= SUPABASE_URL= SUPABASE_SECRET_KEY= NOTIF_SCAN_INTERVAL_MS=0 JWT_SECRET=<random 64 hex> node server.js`
(`/tmp` is the local Postgres socket, no password needed; the empty `SUPABASE_*` keep the test scripts on JWT sign-in). Three checks to run on it: `scripts/smoke-test.sh` (44),
`node scripts/run-postman.js` (181, `INVEX_USER` is the super admin here and an admin for the smoke test; `INVEX_URL=http://localhost:3100/api` plus `INVEX_USER`/`INVEX_PASS` and
`INVEX_STAFF_PASS`/`INVEX_STAFF_PASS_NEW`/`INVEX_ADMIN_PASS`, any policy-valid throwaway values; see `.env.example`), and
`node scripts/stock-behaviour-check.js` (46 steps; run before and after a change to stock code and diff the output).

Database: PostgreSQL, schema `invex`. From 2026-11-27 the team uses one shared Supabase database (`invex-sg`, see State;
setup in `docs/TEAM-SETUP.md`); the owner's old local database is `inventory_db` (user `postgres`). Whole-system description: `context.md`. Config in `backend/.env` (gitignored): `PORT`, `NODE_ENV`,
`DB_*`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `UPLOAD_DIR`, `MAX_FILE_SIZE`. Fresh setup: restore the team's
pgAdmin script (schema + data, not committed). Building from `database/database.sql` + every file in
`database/migrations/` (including `004b`) gives the same schema, with "already exists" noise from `database.sql`.

## Stock forecast

The Forecast page uses outbound order history to estimate daily usage, run-out dates, and reorder quantities by product and location. It requires migration `database/migrations/010_forecast.sql` and supports 7, 14, 30, 60, and 90 days. AI summaries are optional and use the server-side Groq key. CSV and Excel exports use the same location scope as the page. The demo history script accepts an explicit local database and leaves stock quantities unchanged. "Today" and order days are Asia/Manila dates
in SQL and in the Groq prompt; `trend` is NULL until a product has 28 days of OUT history. The summary model is
`GROQ_FORECAST_MODEL` (falls back to `GROQ_MODEL`, then `openai/gpt-oss-120b`; Groq retired `llama-3.3-70b-versatile`) through `backend/services/groqClient.js`.
Demo history on a local copy only: `DB_HOST=/tmp DB_NAME=<copy> node scripts/seed-demo-history.js [--clear]`.
010 is on Supabase `invex-sg` (seen 2026-12-04).
Ask Invex reads the same view through its `run_out` tool (2026-12-07, branch `ask-run-out`): "when will Hotdog run out?",
"kanus-a mahurot ang hotdog?", "what should I reorder?" (only rows with a suggested reorder when no product is named).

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
  2026-12-02 by the owner): a self-registered account is staff with no location, so the super admin assigning a location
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
  runbook `~/Desktop/Invex/supabase-014.sql`; `vw_batch_drift` exists on Supabase 2026-12-04, so 014 was run).
- **Notification scans**: stock writes call `notificationService.requestScan()` (never throws). `runScan` runs one scan
  at a time and queues at most one rerun.
- **Frontend**: React + Vite + TypeScript in `frontend/src` (teammate 1, 2026-11-30; the old HTML pages in `frontend-legacy/`
  were deleted 2026-12-05, see git history). Token, refresh token and user live in `sessionStorage` (`src/lib/session.ts`). Every call goes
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
- 2026-12-07: `006_functions` never landed; its four read functions are `016_functions.sql` (`fn_get_available_stock`,
  `fn_calculate_order_total`, `fn_get_low_stock`, `fn_get_expiring_batches`; `fn_validate_stock_out` is in 015). Reports,
  batches, product stock and orders (`total_amount`) read through them; outputs checked identical to the old SQL.
  Tests: `database/tests/functions.test.js`. `setAuditUser` was dropped: `backend/src/config/db.js` already sets
  `app.user_id` on every write.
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
  of real responses (the owner chose that over driving Postman.app): `node docs/proposal/screenshots/src/capture_api.js`;
  pages: `capture_gui.js` (headless Chrome over DevTools, dark theme by default; INVEX_THEME=light to switch); both need INVEX_URL/USER/PASS and a server on
  a COPY of the database (they add an order, a transfer and a deleted product). Captions describe the current system;
  the text says procedure versions get retaken Dec 3. Audit Trail is a wireframe (`src/audit-trail-wireframe.html`);
  `GET /api/audit-logs` is still a placeholder. Delete refused-with-stock (400) does not exist yet.
  PDF export: open the docx in Word via osascript, `save as active document ... file format format PDF`.
- 2026-11-27: team moves to one shared Supabase database (decision: schema + current data, switch now). Guide:
  `docs/supabase-setup.md`; one-time copy: `scripts/supabase-push.sh`; backend reads DB_SSL / DB_SSL_CA /
  DB_POOL_MAX (`backend/.env.example`). Use the Session pooler (port 5432), never the transaction pooler.
  Only the owner runs the alert scanner; others set NOTIF_SCAN_INTERVAL_MS=0 (0 now really disables it; before
  this fix env.js turned 0 into 15 minutes). Project created
  2026-11-27: `invex-sg`, Singapore (ap-southeast-1), empty. The first project
  `Invex-Inventory-System` (Tokyo) was empty and is paused; delete it in the dashboard
  (the MCP has no delete). Free plan allows 2 active projects (Portfolio + invex-sg). Pushed 2026-11-27 with
  `scripts/supabase-push.sh`; verified identical to local `inventory_db` (row counts + md5 of every table, 14 sequences,
  7 functions, 9 views, 16 triggers, 53 indexes, 65 constraints). `anon`/`authenticated` have no access to schema invex.
  Pooler URL: percent-encode the password (or build it with `read -rs` + python `urllib.parse.quote`).
- 2026-11-27 (later): `.gitignore` hardened (`.env`, `.env.*` except the two `.env.example`, `*.pem/*.key/*.p12`, dumps
  `invex_supabase_*.sql`/`*.dump`/`*.backup`; checked with `git check-ignore`). CA cert saved as
  `backend/certs/supabase-ca.crt` (Supabase Root 2021 CA, valid to 2031-04-26; TLS handshake to the pooler verified,
  hostname OK; it is public, commit it). the owner's `backend/.env` now points at `invex-sg` (old local `inventory_db`
  settings kept commented in the file), `DB_PASSWORD` left blank for the owner to fill. Member guide:
  `docs/TEAM-SETUP.md` (`docs/supabase-setup.md` is now the admin notes). Read-only check passed 2026-11-27 with
  the owner's password (not equal to any password in git history): through `db.js` 19 users, 26 products,
  `search_path` = `invex, public`; laptop→pooler is TLSv1.3, cert `*.pooler.supabase.com` verified against our CA
  (`pg_stat_ssl` shows false because it sees the pooler→Postgres hop). `node server.js` logged "Connected",
  `GET /api/health` 200, `/` 200, `/api/products` without token 401 (test run used `NOTIF_SCAN_INTERVAL_MS=0` so it wrote
  nothing). pg warns "client.query() when the client is already executing a query" from the unawaited
  `SET search_path` in `db.js` `pool.on('connect')`: harmless now, breaks in pg@9. All of this (and the role work)
  pushed to main 2026-11-27 (rewritten as 4976f95 without docs/ or a Claude co-author; force-pushed), after a clean export of the exact tree (`npm ci`, `.env.example` + password)
  passed against Supabase: every GET 200 as super_admin. Staff get 403 "no location assigned": on Supabase none of
  the 13 staff (7 soft-deleted) or 6 super_admins has `location_id`, so a super_admin must assign locations before
  staff can use products/orders/reports. npm 11 skips bcrypt's install script; its prebuilt binary still loads.
  Not done yet: send the password privately to teammate 1/teammate 2/teammate 3, delete the empty Tokyo project in the dashboard.
  Left untracked on purpose: older duplicates `docs/Invex_Advanced_Database_Systems_Proposal.{docx,pdf}`,
  `docs/Invex_Proposal_Diagrams.zip`.

- `docs/` is never pushed (the owner, 2026-11-27): it is gitignored and lives only on the owner's disk. Teammates get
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
  because teammate 2's `006_functions` is not on main; swap in `fn_validate_stock_out` at the TODO when it lands (tests
  unchanged). Audit `changed_by` tests wait for teammate 1's `005_audit_logs` (also not on main). 007 applied to
  `inventory_db` 2026-11-29 (a transfer checked inside BEGIN/ROLLBACK) and to Supabase `invex-sg` the same day
  (MCP `execute_sql`, one transaction; source md5 of all 5 identical to `inventory_db`; not SECURITY DEFINER;
  anon/authenticated still have no USAGE on `invex`). Security advisor: "Function Search Path Mutable" WARN on the
  5 procedures and the 7 older trigger functions; low risk (invoker rights, every object schema-qualified); fix
  would be `SET search_path = ''` in a new migration. The app calls the procedures since `015` (2026-12-05).
  Local `main` is stale (1841af4) and a remote named `main` also exists, so plain `main` is ambiguous: use
  `origin/main`.

- 2026-11-29 (forecasting, designed and planned, **nothing built**): a Forecast page with usage per day, days left,
  run-out date and suggested reorder per product and location, plus a Groq-written summary on request. Design
  (approved): `docs/superpowers/specs/2026-11-29-ai-forecasting-design.md`; plan (7 tasks):
  `docs/superpowers/plans/2026-11-29-ai-forecasting.md`; copies in Obsidian as `Invex AI Forecasting Design` and
  `Invex AI Forecasting Implementation Plan`. Migration will be `010_forecast.sql`. Waiting on: PR 7 merged, the owner's
  free Groq key in `backend/.env` (`GROQ_API_KEY`), and a choice of how to run the plan. The proposal's Limitations
  line ("No demand forecasting") is the owner's to change.

- 2026-11-30 (Ask Invex, designed and planned, **nothing built**): a page where users ask questions in plain language;
  Groq picks one of nine fixed queries, the server checks role and location, Groq words the answer, the table is
  always shown. Design (approved): `docs/superpowers/specs/2026-11-30-ask-invex-design.md`; plan (8 tasks):
  `docs/superpowers/plans/2026-11-30-ask-invex.md`; Obsidian copies `Invex Ask Invex Design` / `Invex Ask Invex
  Implementation Plan`. Migration will be `011_ask.sql`. Built **after** forecasting (it reuses its Groq service).

- 2026-12-01 (Forecast UI mockup): draft PR 8 (teammate 1: React + Vite + Tailwind in `frontend/`, old pages to
  `frontend-legacy/`, Supabase Auth) is open with 6 blockers, so which frontend gets the Forecast and Ask Invex pages
  is **undecided**; both plans assume the plain HTML pages. the owner chose a standalone mockup first:
  `~/Desktop/Invex/forecast-mockup/index.html` (outside the repo; `python3 build.py` there rebuilds it and inlines the
  real `style.css`, `sidebar.css`, `reports.css` and sidebar). the owner asked for it minimal (2026-12-01): only a
  short AI summary and one table (Product, On hand, Used/day, Runs out as "In N days" + date, Reorder, Status).
  No Trend or Days-left columns, no filters, CSV is a link under the table. the owner approved this look 2026-12-01; design 5.5 and plan Task 6 now follow it, and
  a frozen copy of the mockup is in `docs/superpowers/mockups/forecast/` (the plan ports from there). Sample data only.
  Preview: launch entry `invex-forecast-mockup` (port 8766) in `~/Desktop/Invex/.claude/launch.json`.

- 2026-12-01 (frontend decided: React; Supabase Auth live): the owner chose to finish teammate 1's React + Supabase Auth.
  Fixes are PR #9 (`leo-fixes` → `leo`, worktree `~/Developer/Invex-leo-fixes`). The 11 users with an email were
  imported into Supabase Auth the same day (same passwords; one account has no email and two share one: fix those, then re-run `node scripts/import-users-to-supabase.js`). Forecast plan rewritten for React:
  `docs/forecasting-plan.md` (+ .pdf) in this checkout's gitignored `docs/` (moved from the removed leo-fixes worktree 2026-12-04); Obsidian
  `Invex AI Forecasting Implementation Plan (React)`. Nothing built yet. Local branch `admin-only-accounts` (closes
  sign-up in Supabase mode + React Users page) is committed but not pushed. Do not run teammate 1's original `leo` branch
  with the Supabase keys set: it hands out super_admin (fixed only in PR #9).

- 2026-12-05 cleanup: removed `frontend-legacy/`, the Postman app exports (`postman/collections`, `postman/globals`,
  `postman/.postman`, duplicate `postman/postman/`), root `Invex_Full_API_Collection.json`, local `backend/node_modules`.
  Kept `postman/Invex_Collection.json` (used by `scripts/run-postman.js`) and `docs/` (gitignored, local only).

## Secrets in git history (found 2026-11-27, not rewritten)

The repo `FebyStack/Invex-Inventory-System` is **public**. `backend/.env` was committed in c65faa5 through 9864ddc and
removed in a1305bd (all on origin/main), so the old files are readable in history: local `postgres` password and
`JWT_SECRET`. None of them is in use any more (checked 2026-12-23). Nothing else tracked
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
- `database/database.sql` builds an empty database with no errors since 2026-12-05 (branch `finish-gaps`: 9 column adds
  made `IF NOT EXISTS`, 13 repeated triggers removed; the built schema is byte-identical to before). Built from the files, the database lacks `stock_adjustments.to_location_id`, `TRANSFER` in two CHECKs and
  four indexes that the live database has; `004b_transfer_adjustments.sql` adds them.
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

- 2026-11-23: team is the owner (procedures, PM), teammate 1 (schema, audit, triggers, views), teammate 2 (functions, API), teammate 3
  (diagrams, proposal, frontend, QA). Procedures do not generate location SKUs; the API calls `ensureLocationSku`
  in the same transaction before `CALL` (`backend/src/utils/callProcedure.js`, planned).
- 2026-11-23: moved from `~/Desktop/Invex` to `~/Developer/Invex` because iCloud kept offloading the Desktop copy.
- 2026-11-23: for the Advanced Database project only the five stock operations move into PL/pgSQL procedures; audit
  goes to a new trigger-written `audit_logs` table and `activity_logs` stays for app events. Reasons are in the plan.
- 2026-11-29: forecasting counts only OUT orders as demand (not adjustments, transfers or Products-page edits); the
  maths lives in the database (function + view), Groq's free tier only writes the summary text, and demo history is
  seeded into a local copy only, never Supabase. No Anthropic API key or paid usage.
- 2026-11-30 (superseded 2026-12-02 by the layered design below: AI-written SQL and super-admin money questions now exist): Ask Invex uses fixed safe queries, not model-written SQL (role-based access is a requirement); Groq
  never gets user names, prices, suppliers or notes; the query-choosing call never sees database text; no money
  questions; conversations are not saved.

- 2026-12-01: teammate 1's React frontend + Supabase Auth (PR #8, branch `leo`) is kept; the owner chose to finish Supabase
  Auth rather than fall back to the JWT login, and to import existing users into Supabase. Fixes live on branch
  `leo-fixes` (PR into `leo`): pool export, no super_admin fallback, id-based account link, safe register, refresh,
  `/ws`, change password, admin user sync, server-side location gate, no-location pop-up, pnpm workspace.
- 2026-12-02: PR #8 (`leo` → `main`) merged as `8745521` with the admin bypass (the owner; the ruleset needs 1 approval
  and no teammate could approve). It carries #9 (Supabase Auth fixes), #10 (sign-up closed in Supabase mode, Users
  page) and #11 (every page ported to React, original Dashboard restored). `main` is now React + Supabase Auth, run
  with pnpm. Tested against Supabase 2026-12-01 (login, every page, notifications, refresh; reads only). The
  ruleset's bypass list now includes Repository admin.

- 2026-12-02 (Ask Invex v2, **built**, merged into main via PR #7 on 2026-12-02; branch and worktree removed): full-screen
  overlay (top-bar button, Ctrl+K / Cmd+K, prompt "Unsa'y atong pangutana?"); Groq picks one of nine fixed read-only
  queries (`backend/services/askTools.js`), the server enforces role + location (`askService.js`), answers mirror the
  question's language with Bisaya fixed lines (`askText.js`); per-user memory `invex.ask_history` in `011_ask.sql`
  (hard-deleted, 50 per user: an exception to soft deletes). Design: `docs/superpowers/specs/2026-11-30-ask-invex-design.md`
  section 9; plan `docs/superpowers/plans/2026-12-02-ask-invex-v2.md`.
  - **Model:** Groq retired `llama-3.3-70b-versatile`; default is `openai/gpt-oss-120b` with `reasoning_effort: low`
    (`GROQ_MODEL` overrides). Free tier is about 8,000 tokens/minute per key, roughly five questions a minute; a busy
    second call falls back to the plain "Mao ni akong nakit-an" sentence (table still right).
  - **Checks:** `pnpm test` 184/184; smoke 39/39, Postman 96/96, stock-behaviour identical to origin/main; real-Groq
    routing check `node scripts/ask-eval.js` 24/24 (twice; takes ~6 min on the free tier); `scripts/ask-answers.js`
    prints five real answers (local-only: needs the `invex_ask` copy and user `askstaff`). Browser-checked on
    `invex_ask` via launch entry `invex-ask-server` (port 3130).
  - **Known, accepted:** a wrongly routed question stays wrong on repeats until rephrased (memory keeps the routing);
    the number check accepts any digit run in the rows, so a wrong small number can pass (table always shown); audit
    "changed by" is "System" for app edits (nothing sets `app.user_id`); JWT mode keeps a user's location in the token
    until they sign in again.
  - **Voice:** kit `~/Obsidian/Humanize/brands/invex.md` (the owner approved all six test lines 2026-12-02; they are the
    prompt examples in `askText.js`; the kit file itself never goes in the repo).
  - **PR #7** reviewed and fixed (83020c1: paging order, 400s, lock_timeout, honest TEST_CASES.md). Claude Code blocks Claude
    from admin-bypass merges: the owner merges #7 and #14 himself. (Without `011` Ask still works, memory off; `011` is now on Supabase.)
  - **2026-12-02 merged:** PR #7 (audit logs + Ask, #14 was stacked into it) is on `main` as `b0f18c4`. `005` + `009` applied to
    local `inventory_db`; on Supabase the owner ran them in the SQL editor (verified 2026-12-02: table, 3 views, 21 triggers; anon still has no USAGE on `invex`). Check:
    `audit_logs` and `vw_audit_trail` exist, 21 non-internal triggers in schema `invex` (16 before).
  - **Open (old list, partly done):** merge PR #7, then retarget the Ask PR to `main`; after PR #13 (redesign) merges, move the Ask button into its
    `topbar-actions` slot and restyle the Audit Logs page; `011` applied to Supabase by the owner 2026-12-02 (verified: `ask_history`, `fn_top_movers` returns rows, no anon/authenticated access).
  - **Local launch entries** in `~/Desktop/Invex/.claude/launch.json` now all carry the full local override (they used to
    set only `DB_NAME`, which connects to Supabase).

- 2026-12-02 (Ask accuracy + answers everything, branch `ask-overlay-tweaks`, worktree `~/Developer/Invex-askfix`,
  PR #15, merged 2026-12-04): layered answers per the owner: (1) phrase rules `askRules.js` (+ exact time words `askTime.js`,
  location shorthands like "lab 2", typo-tolerant products) → fixed queries; (2) AI pick reviewed by a second AI call,
  disagreement → user picks between two readings (`clarify`); (3) other data questions → AI-written read-only SQL over
  branch-scoped `invex.ask_v_*` views (migration `012`), run on its own login `invex_ask_reader` (migration `013`,
  env `ASK_DB_USER` / `ASK_DB_PASSWORD`; unset = custom questions off), validated + reviewed, table shown, marked
  AI-written; (4) non-data questions → help chat from `askHelpGuide.md`, never with data. Answers for (1)-(2) are
  server-written (`askAnswer.js`), not AI. Money (prices, value) super admins only. Overlay: left-aligned, follow-up
  prompt "Unsa'y laing pangutana?" / "What else?", "Open <page> →", "Dili mao" retry, choice buttons.
  - **Groq free tier:** 200,000 tokens/day/key on `openai/gpt-oss-120b`; a rule-matched question costs 0, an AI-picked
    one ~3,300 (pick + review). Don't run evals on demo day; use a fresh key for the demo.
  - **Tests:** `pnpm test` 359/359; free rules check `node scripts/ask-eval-rules.js` (47/120 matched, 0 wrong);
    real-model run `node scripts/ask-eval-full.js` (resumes; results in `scripts/eval-out/`, git-ignored): **120/120 pass** on 2026-12-04 (rules 49, AI-checked, refusals, SQL, help).
  - **Supabase:** run `~/Desktop/Invex/supabase-012-013.sql` (views + reader login), then set the reader's password
    (manual line in that file) and put `ASK_DB_USER=invex_ask_reader.<project-ref>` + password in each `backend/.env`.
    **Applied on `invex-sg` 2026-12-05** (the owner said to). Verified: `invex_ask_reader` reads only the ten `ask_v_*`
    views, writes nothing, belongs to no role, read-only + 3 s timeout. **It has no password yet**, so custom
    AI-written questions stay off until the owner sets one and fills `ASK_DB_USER` / `ASK_DB_PASSWORD`. Also confirmed:
    no anon/authenticated access to `invex`, schema not exposed through the Supabase API.

- 2026-12-04 cleanup: GitHub keeps only `main`, `ask-overlay-tweaks` (PR #15), `batch-quantities` (PR #16),
  `apple-redesign` (PR #13), plus teammate 3's `feature/stock-forecast` (no PR yet) and stale `my-new-feature`. Worktrees:
  `~/Developer/Invex-askfix` (#15), `~/Developer/Invex-batches` (#16), `~/Developer/Invex-redesign` (#13).
  Claude Code blocks Claude from admin-bypass merges: the owner merges.

- 2026-12-02: Ask Invex answers in layers: phrase rules, then a fixed query checked by a review call, then
  `query_data` (Groq writes one SELECT over the `invex.ask_v_*` views, a second call reviews it, `askSql.validateSql`
  checks it, it runs as `invex_ask_reader` in a READ ONLY transaction with a 3 s timeout), then `general_help` (a
  free answer from `backend/services/askHelpGuide.md`, no data). Money views return rows for super admins only.
  The reader role is only a hard wall while no function call gets through: the app login can `SET ROLE` back via
  `set_config('role', ...)`, so validation allow-lists functions and runSql re-checks role and scope after the query.
  Migration 012 (also `~/Desktop/Invex/supabase-012.sql`) must be run on Supabase by the owner.

- 2026-12-05, branch `finish-gaps` (the "What is not finished" list in the system documentation):
  - **Procedures wired in.** Migration `015_procedures_v2.sql` rewrites the five procedures to match the app (batch
    sync, no stock-on-hand check on product delete), adds `fn_validate_stock_out`, and moves the batch rules into
    the database (`fn_sync_batches`, `fn_move_batches`, `fn_batches_add`, `fn_batches_take`); `stockModel.js` now
    calls those. IN/OUT orders, `/api/transfers`, adjustments, Products quick edits, Locations stock import and
    product delete call the procedures (`callProcedure` / `call`; `before` makes location SKUs, `after` reads back).
    Still JS: order/adjustment reversal, TRANSFER orders, CSV product import (same database batch functions).
  - **Audit author.** `authenticate` runs the request inside `actor` (AsyncLocalStorage, `backend/src/config/db.js`);
    `withTransaction` and single audited writes set `app.user_id`, so `audit_logs.changed_by` is the signed-in user.
  - Wrong codes fixed: adjustment undo with stock gone → 400; stock import with an unknown location → 409.
  - `database.sql` cleaned (above); test setup now builds it with `ON_ERROR_STOP=1`. `README.md` added.
  - Sign-up left as is (the owner: the location assignment is the approval step). Old secrets: the owner rotates
    `DB_PASSWORD`, `JWT_SECRET` from the old `backend/.env` and the committed Postman environment passwords; history
    is not rewritten.
  - Tests: 417/417 (new `database/tests/wiring.test.js`). `015` is on Supabase `invex-sg` (seen 2026-12-05 read-only:
    the five `fn_*` exist and the procedures call them), including the uncommitted local `REVOKE EXECUTE ... FROM
    PUBLIC` on those five functions (their ACL is `postgres` only; `invex_ask_reader` and `anon` cannot run them).
    That REVOKE and its test in `procedures.test.js` are still uncommitted on local `finish-gaps`.

- 2026-12-04 (all merged except the redesign): `main` is `ad4238d` with PR #15 (Ask layers), #16 (batch syncing)
  and #17 (forecast). **PR #13 `apple-redesign` stays open: the owner said do not merge it.** Supabase `invex-sg`
  checked read-only the same day: `010`, `011` and `014`'s `vw_batch_drift` are present; `012`/`013` are not
  (17 tables, 14 views, 21 triggers, 5 procedures, 10 functions). Whole-system write-up:
  `~/Desktop/Invex/Invex-Documentation.md`; Obsidian `Invex System Documentation`.

- 2026-12-09: revised proposal `~/Desktop/Invex/Fantastic 4 (Updated).docx` (41 pages) brings the Nov 27 proposal in line
  with the build and adds Section 13 (changes since Nov 27). Built from a patched copy of `build_proposal.py` saved as
  `~/Desktop/Invex/build_proposal_revised.py` (screenshots 8-14 now the Dec 5 React shots from `defense-deck/shots/`).
  Same day: all diagrams except the Gantt redrawn to the as-built system (17 tables / 31 FKs read from Supabase,
  React, Supabase Auth, Forecast, Ask Invex, unbuilt triggers removed). New PNGs + patched scripts in
  `~/Desktop/Invex/diagrams (Dec 9)/` (`src/`); `docs/diagrams/` untouched. Postman shots are still the Nov 27 ones.
  Later same day: all figures redrawn again with the diagram-design skill into `~/Desktop/Invex/diagrams-clean/`
  (11 figures: architecture, IPO tree of 5 modules, context DFD, level-1 DFD parts A/B, ERD parts A/B/C, use case
  roles + stock move, Gantt merged to 12 rows). Build with `src/run.sh <fig>:<slug>` (self_check + verify_geometry,
  all 0 findings). The docx now uses these, plus Word Tables 4.1 (requirements) and 4.2 (IPO per module);
  `build_proposal_revised.py` points `DIAGRAMS` at `diagrams-clean`.
  Evening: ERD redone as 4 parts A–D (`erdkit.py`): all 17 tables in full once, all 31 FKs as row-to-id lines
  with N/1/0..1 chips, PK/FK/UQ badges; checked against live invex-sg. Docx output is now `Fantastic 4 .docx`
  (user renamed it); Figures 6a–6d. User froze the DFD and use case figures: do not change them. Figure 4a + its paragraph restored to the user's 15:05
  version (four roles incl. new hire); the code-accurate role-fix version is kept as `src/*rolefix*.bak`.
  Later (2026-12-09): user wanted ONE ERD, not parts. `diagrams-clean/src/fig_erd.py` → `invex-erd.png` (3 columns,
  hubs in the middle, layout searched for fewest crossings, cached in `erd_layout.json`; `ERD_SEARCH=1` re-searches).
  Swapped into the user's current `~/Downloads/Fantastic 4.pdf` (36 pages) by PDF surgery (Swift + filtered page
  variants, scratchpad); p10 D, 6.1, 6.2 Keys/Constraints, 6.3 updated. Pages 18 and 36 still say 15 tables / 28 FKs.
  The docx (`Fantastic 4 .docx`) still has the 4-part ERD.

- 2026-12-09 (branch `dropdown-ui-fixes`, off origin/main 43df58a, not committed): dropdown + toast pass, tested in the
  built-in browser on local copy `invex_ask` (launch.json `invex-dropdown-api` :3150 + `invex-dropdown-dev` :5175;
  015/016 applied to `invex_ask`). `components/Select.tsx` portals its menu to `<body>` (inside `.modal-content`'s
  transform it opened offset and clipped) and Escape closes only the menu; the Products Locations/Unit pickers and the
  Adjustments product search do the same. Long option labels wrap. Collapsed sidebar expands while the account menu is
  open (`.sidebar.menu-open`; keyboard/touch got a 47px clipped menu). Logs filters show readable labels
  (`format.ts humanize`). New `components/Toast.tsx`: `toast('…')` after every add/edit/delete (Toaster in AppLayout).
  Dashboard chart ticks are distinct integers; Reports movement rows have unique keys.
  Same day, later: `Modal` takes `scope` (the page class) because dialogs are portaled to `<body>` and page-scoped
  rules (`.categories-page .color-picker`, `.products-page .form-grid`, combobox lists, `.orders-page .modal-content`)
  had stopped reaching them; category/location swatches rendered 4px wide. New `components/ColorPicker.tsx` (radio
  group, check on the chosen swatch, color name in the label, color-wheel swatch = native `<input type=color>` for any
  hex; both endpoints accept `#RRGGBB`). Users row icons were swapped (+ for edit, magnifier for delete): now
  pencil/trash. On phones `.list-table` columns marked `col-wide` hide and `.only-narrow` lines show in the first cell
  (Users: Name | Actions).
  Form feedback (`lib/formErrors.ts`, installed in `main.tsx`): the browser's `invalid` events become a message under
  each field + red outline + focus on the first + one error toast; `fieldError(id, msg)` for custom checks. Use native
  `required`/`min`/`type` on fields first; required `Select`s render a hidden input so they're checked too. `ErrorText`
  also toasts, so failed saves raise an error toast. `<Toaster />` now lives in `App.tsx` (login/register included).

- 2026-12-09: full backend security review (read-only, nothing changed). Verdict: request changes, 3 high (cross-location
  stock moves via IN/OUT orders, transfer pulls from any location with no role check on POST /api/transfers, Ask views
  lack security_barrier so an error oracle leaks other locations), 10 medium. Full list with file:line and fixes:
  Obsidian `Claude Code/Invex Backend Security Review 2026-12-09`. Highs fixed on branch
  `security-fixes` (see that branch's PROJECT.md); 017 applied to Supabase `invex-sg` 2026-12-09.

- 2026-12-09 (branch `security-fixes`, worktree `~/Developer/Invex-secfix`, off origin/main 8e54438, not committed): the
  three high findings of the backend security review (Obsidian `Claude Code/Invex Backend Security Review 2026-12-09`).
  Non-super-admins now move stock only at their own location: IN orders must land there, OUT/TRANSFER orders, transfers
  and TRANSFER adjustments must leave from there (any destination); pulls from another location get 403
  LOCATION_FORBIDDEN (the transfer form still lists every source, so staff see that message). Ask views are
  `security_barrier` (012 edited + new `017_ask_views_barrier.sql`) so a 1/0 in the asker's WHERE cannot probe other
  locations. Tests: `database/tests/locationScope.test.js` + one in `askSql.test.js` (fail on old code, pass now);
  `pnpm test` 442/443, the one failure (askService "location shorthands", Bisaya vs English line) is already on main.
  017 applied to Supabase `invex-sg` 2026-12-09 (the owner said to; verified: 10 views security_barrier, reader still
  reads all 10, anon/authenticated none, EXPLAIN puts the asker's WHERE above the location filter). The other 10 medium / 14 low findings are not fixed.

- 2026-12-22 (clinic version, eleven stacked PRs "Clinic N of 11", merge in order): Invex becomes the stock system of one
  clinic business with two sites. Approved spec: `~/Desktop/Invex/Invex Clinic Locked Spec.md`; progress:
  `~/Desktop/Invex/Invex Clinic Build Progress.md`. The repo is public: site names never go in it ("Site A"/"Site B").
- Clinic 1 of 11 (branch `alert-and-submit-fixes`): a form sent twice saves once. The page sends an `Idempotency-Key`
  header (`newSubmitKey` in `lib/api.ts`, one per opened form); `backend/middleware/submitOnce.js` puts it in
  `submission` and `withTransaction` claims it in `invex.submissions` (migration `018_submissions.sql`) inside the same
  transaction. A repeat answers 200 `{ duplicate: true }`; the same key with different contents answers 409
  `ALREADY_SAVED`. Low-stock and expiry alerts are closed when the problem is gone (`notificationModel.resolveMissing`)
  so they return when it returns. 018 is **not applied on Supabase**; run it before deploying.
- Clinic 2 of 11 (branch `clinic-2-roles-sites-signin`, migration `019_roles_sites_signin.sql`): roles are `super_admin`
  (views all, manages accounts and settings, moves no stock), `admin` (was `sub_admin`; all sites, no own site) and
  `staff` (own site). `backend/src/utils/capabilities.js` is the only file that knows roles; routes use
  `requireCan('…')`, the app uses `can('…')` from `lib/session.ts`. Sign-in is Invex's own session in both modes
  (`invex.sessions`; Supabase only checks the password): httpOnly cookie on `/api/auth`, 30 days; the 15-minute access
  token lives in memory. No sign-up: `scripts/setup-clinic.js` + gitignored `clinic.setup.json` make the sites and the one
  super admin; the Staff page makes the rest; accounts are disabled, not deleted. Wrong sign-ins are counted in the
  database (5 per account and address, 30 per address, 15 minutes); `TRUST_PROXY` must match the host. One product
  code (`products.sku`); `product_stock.location_sku` is gone. Alerts are per site. 019 is **not applied on Supabase**,
  goes live together with the code (old code reads the dropped column), and no older migration may run after it.
- Clinic 3 of 11 (branch `clinic-3-offline-sync`, migration `020_offline_sync.sql`): Stock, Stock out and Stock in work
  without a connection. The app keeps its site's stock and the records people make in IndexedDB
  (`frontend/src/lib/offline/`; rules in `stock.ts` mirror the server's and are tested by `deviceStock.test.js`), and
  `POST /api/sync` saves each record once, by its id. A new kind of record is one file in `backend/services/records/`
  (`capability`, `validate`, `apply`). Sent at once (`live`), a record is refused when it cannot be done; sent later, it is
  always kept: saved with a review or held. Reviews (`invex.stock_reviews`, page To review) are decided by an admin.
  One item that cannot be saved is held alone (`leaveOut`), the rest is saved. In Safari outside the Home Screen nothing
  waits on the device: saving needs a connection there (`lib/homeScreen.ts`).
  `POST /api/orders`, `sp_process_stock_in/out` and `fn_calculate_order_total` are gone: 020 goes live together with the
  code. The service worker comes from a small plugin in `frontend/vite.config.ts` and needs https or localhost. Cookie
  path is now `/api`. 020 is **not applied on Supabase**.
- Clinic 4 of 11 (branch `clinic-4-product-photos`, migration `021_product_photos_barcodes.sql`): a product has a front
  and a back photo (`invex.product_photos`, in the database, served only to signed-in people), a strength, form and maker,
  and barcodes with their pack size (`invex.product_barcodes`). Page `/products/new`: two photos, the AI fills in what it
  can read (`backend/services/photoReadService.js`, `GROQ_VISION_MODEL`, `PHOTO_READS_PER_DAY`), the person checks it.
  Photos taken for reading are never stored or logged; `invex.photo_reads` keeps only who, when and how it went. Barcodes
  are read on the device (`frontend/src/lib/barcode.ts`, `zxing-wasm`, own wasm file). `components/scan/Camera.tsx` is
  the only camera code. Same name with another strength is another product. Small photos are kept offline and removed at
  sign-out. 021 is **not applied on Supabase**.
- Clinic 5 of 11 (branch `clinic-5-plus-button`, migration `022_scan_undo_devices.sql`): the **+** button opens Stock out or
  Stock in (`/scan/out`, `/scan/in`, `components/scan/`). A photo is matched by name and strength
  (`backend/services/matchService.js`: certain, or it asks), else the barcode, else a search by name; the photo and what
  was read are never kept. Barcodes are looked up on the device. Every record can be undone (`/api/records/:kind/:id/undo`:
  staff their own within 5 minutes, admins any, super admin with a reason) and goes back into the lots it came from; the
  Records page replaced Orders. Shared iPads (`invex.devices`): the browser itself is signed in and each record carries a
  person and a 4-digit PIN, encrypted for the server (`backend/src/utils/pinBox.js`, `frontend/src/lib/pin.ts`; key from
  `JWT_SECRET`), so a PIN cannot be checked on the device. What a shared device may call is a closed list
  (`authMiddleware.js`). Set-stock, adjust-stock and import-stock are gone; corrections are for admins. 022 is **not
  applied on Supabase**.
- Clinic 6 of 11 (branch `clinic-6-restock-labels`, migration `023_restock_push_labels.sql`): each site has a low and a fill
  level per product (`product_stock.low_level`, `fill_level`; `products.reorder_level` is gone). `invex.fn_restock` is the one
  place that says what is low. The Restock page and its PDF list what to order; an admin marks it Ordered, and it stays quiet
  until the expected date. Every full hour of a site's opening hours (`backend/services/restockService.js`) its people hear
  how many items are to order, in the bell and by push (`pushService.js`, `VAPID_*` in `backend/.env`; without them push is
  off). `RESTOCK_SENDER=off` on every server but the clinic's own: `.env.example` has it on that line. Box labels
  (`invex.box_labels`, `labelPdf.js`: QR stickers, 24 on an A4): a scanned box comes in whole, once, and stock out counts
  down what is left in it. Notifications are read per person. 023 is **not applied on Supabase**, goes live together with
  the code (it drops `reorder_level`), and 019 may not run after it.
- Clinic 6b (branch `clinic-6b-what-if-security`, migration `024_what_if_fixes.sql`): fixes from a what-if hunt and a
  security audit of parts 1 to 6; it also contains `security-quick-fixes`. What to know when adding code:
  - **A route** reads a body only through `middleware/readInput.js`: text is cleaned, and a field that is a list or an object
    must be named in `COMPOUND` there. Limits per person and device are in `middleware/limits.js`. `securityHeaders.js` holds the
    content policy: a new outside address, inline script or font has to be allowed there.
  - **The database** stops a query after 30 seconds (`db.js`); a longer one sets its own limits. 024 takes the right to run
    functions from everybody: a later migration that adds a function does the same at its end.
  - **Lots:** pieces of a tracked product are always in a lot; without a date that is the lot `No date`. Another date is
    another lot (`fn_lot_for`). Usable stock is `vw_usable_stock` everywhere.
  - **Late records** are saved as far as possible (`leaveOut` in `syncService.js`); the rest waits for an admin. A PIN is sealed
    together with its record (`pinBox.js`, `pin.ts`); the old seal can go once no device has `pin_contents_since` empty.
  - **Accounts and sites** are locked before a decision about them; only fields that were sent change.
  - **A list sent from a browser without the Home Screen** is kept until somebody was told what became of it
    (`lib/offline/useSaveList.ts`, `/sync/settle`): every form that saves such a list uses that hook.
  - Uploads stay in memory; `backend/uploads` is not used any more. 024 is **not applied on Supabase**; it runs before the code.
- Clinic 7 of 11 (branch `clinic-7-transfers`, migration `025_transfers.sql`): a transfer is asked for (optional), sent and
  counted. Sent pieces are at neither site until they are received (`invex.transfers`, `transfer_items`, `transfer_lots`); sending and
  receiving are records (`transfer_send`, `transfer_receive` in `backend/services/records/`), so they work without a
  connection; every other step is a route (`backend/services/transferService.js`). The receiving site never sees the number
  sent before its count: whatever new code reads those tables has to hide it (`transferBlind.test.js` walks every route).
  One person cannot send and receive, or send what they asked for; unknown counts as the same person; an admin passes with a
  reason; the database refuses it too. Missing pieces wait for an admin (found, returned, lost). Cancel ends when the sending site
  says the stock is back; `reverse` takes a received one back. After 24 hours both sites are reminded, once a day; the site that
  waits is told when a request is declined, or an admin stops it (`transferReminder.js`). Admins see the number sent before the
  count only where they look it up (a button, `GET /transfers/:id/sent`; Records, movement log, product history, audit log, Ask), not
  on the dashboard. A labelled box travels whole and works nowhere meanwhile. The one-step transfer is gone
  (`POST /api/transfers`, `sp_transfer_stock`, adjustments of type TRANSFER); its rows stay readable. 025 is **not applied on
  Supabase** and goes live together with the code: older code calls the procedure it drops. When 024 runs again later, 025 has to
  run again after it.
  - **The app half** (branch `clinic-7-app`): Send and Receive in the + sheet, the Transfers page, the question at stock in, To review and
    Records. The rules are in `frontend/src/lib/transfers.ts`, the list form both pages share in `components/transfers/useListForm.ts`;
    it saves through `useSaveList.ts`, like the scan pages, so a list without an answer has one set of rules. An unread message about
    a saved count is only compared with a count of the same transfer (`maybeSame`). A form in a dialog over one of these pages
    needs `stopPropagation`, or Done of the page is pressed too. The device database is version 4: `db.ts` cannot go back.
- Clinic 8 of 11 (branch `clinic-8-counts`, migration `026_counts.sql`): the stock is corrected by counting it, and in no other way. A
  count is a record (`count`), so it works without a connection. No daily list unless a site sets one (`locations.daily_counts`, 0 since the evening check), chosen
  once a day. Up to 5 pieces and up to 10% off is corrected at once; more waits for an admin (`count_difference`). Typing in a correction,
  choosing its reason and changing the quantity of a lot are gone (`POST /api/adjustments`, reason codes); old rows stay readable. The
  rules are in `context.md` ("A count …"). What to know when adding code:
  - **A count is blind, not secret:** people who count see no finished stock figure of a product that is still to be counted, and no
    number that gives it in one step. `countBlind.test.js` walks every route; a new field of a record, refusal or review is hidden until
    `countModel.js` names it. Adding up movements stays possible.
  - **What changes the stock of an earlier moment** (late records, undo, decisions, also refusing a write-off) goes through
    `countService.around()`, or a later count is applied twice, or is right about pieces that never left and nobody is told.
  - **Pieces come in only with a movement.** Also those of an import and the first stock of a new product (`deliver` in `records/stock.js`).
  - 026 is **not applied on Supabase**. It goes first, then the code: the older code works with it. After 025, by whoever owns the
    database: `psql -v ON_ERROR_STOP=1 -d "<connection string>" -f database/migrations/026_counts.sql`. When one of 021 to 025 runs
    again later, 026 has to run again after it.
  - **The app half** (branch `clinic-8-app`): Count in the + sheet (`/scan/count/:product?`), the Counts page (today's list from the
    snapshot, history from the server), Lots instead of Batches with the expired ones and the write-off totals, both kinds of count reviews,
    the dashboard card, "Products to count each day" on Sites. The Adjustments and Reason codes pages are gone; `/adjustments`, `/reason-codes`
    and `/batches` lead to Counts and Lots. The rules are in `frontend/src/lib/counts.ts`. A product to be counted has no number for who may count
    it: the server sends `null`, the device stores `null` (`isCounted`), pages show "Count it first" (`CountFirst.tsx`); never turn that
    `null` into 0. A count is saved through `useSaveList.ts` like every list. Device database version 5. What becomes of a
    count after a refusal or an undo (`counts` in the answers) is said by `countsText` in `lib/records.ts`; what an import does with
    each row by `whatHappens` in `lib/importRows.ts`. No + button on pages with a camera or a Save bar (`OWN_BUTTONS` in `AppLayout.tsx`).
- Clinic 9 of 11 (branch `clinic-9-system-exports-backups`, migration `027_system_health.sql`), the server half: `GET /api/system/health` for the super admin (hourly messages, push, photo readings,
  wrong sign-ins, errors, database size, what waits, backups, devices that did not sync for a day; one block that fails leaves
  the others), wrong sign-ins and server errors noted without any value (`eventModel.js`, `describeError.js`), unlocking a PIN,
  `users.guide_seen_at`, `GET /api/export/records` and `/export/transfers` (what a person may not know yet is empty there too: both go through
  `show` of their service), `GET /api/reports/site-comparison`, names for every log action (`actionNames.js`). Nightly backup at 02:00 (`backupService.js`): `pg_dump` of the schema, AES-256-GCM, read back, 30 days;
  `BACKUP_KEY` and `BACKUP_DIR` on the clinic's server, `BACKUP_HOUR=off` on every other. `scripts/restore-backup.js` puts one into
  an empty database; README has the steps. Losing `BACKUP_KEY` loses the backups. The script (`makeSafe`) moves every sequence of the schema far ahead, further with every second since the backup (ids are int4: its comment says how long that holds), makes `product_codes_seq` (the floor of new product codes, only there after a restore), and deletes the sessions of people. The sessions of shared iPads get `ended_at = 'infinity'`: not confirmed. Then nothing answers them and `/auth/refresh` says 403 `DEVICE_UNCONFIRMED`, never a 401, on which the app would clear the iPad; `POST /devices/:id/confirm` (Shared iPads) opens them again. Whatever counts up without a sequence has to be added there. Files are never replaced. One goes only when it is older than `BACKUP_KEEP_DAYS` before the one just made and that many days with a backup are newer; files dated later are left alone and named on the System page. A migration that makes a new table: a restore of an older backup needs it run after the script, so its numbers start at 1 again. 027 got the columns `stopped` and `folder` of `backup_runs` before it went anywhere: a test database made with the first form has to be made again. `pnpm start` keeps node's memory for short-lived objects small (`--max-semi-space-size=8`): large exports need half as much. 027 is **not applied on Supabase**; it goes
  before the code, after 026, by whoever owns the database: `psql -v ON_ERROR_STOP=1 -d "<connection string>" -f
  database/migrations/027_system_health.sql`. When one of 022 to 026 runs again later, it names the files that have to follow (up to 028). A new migration goes on
  top of `MIGRATIONS` in `systemModel.js` (a test says so).
  - **The app half** (same branch): the System page (`/system`, `lib/system.ts` has the words of every card), Compare sites as a tab of
    Reports, CSV and Excel on Records and Transfers with the filters of the page (`lib/exports.ts`, `ExportButtons.tsx`), the guide after
    the first sign-in (`lib/guide.ts` has the cards per role, `guideSeen.ts` when it shows; on a shared iPad once per device), Cabinet links
    (`/cabinet-links`, admins: the link to `/scan/out` for an NFC sticker or a QR code), readable names in Activity and Data changes
    (`lib/activity.ts`). A file in Invex on the Home Screen of an iPhone or iPad goes to the share menu (`lib/download.ts`, `FileReady.tsx`).
    Expiring soon in Reports leaves out empty lots; the movement log and the dashboard say Count and Write-off instead of Correction.
- Clinic 9b (branch `clinic-9b-phone`, on top of 9, no migration): below 768 px Invex has its own layout; from 768 px nothing changed. The
  switch is `usePhone()` in `lib/phone.ts` and the same width in `styles/phone.css`. `BottomBar.tsx` (Today, Stock, +, Inbox, Menu)
  takes the place of the menu button, the bell and the round +; its links and badges come from `navGroups` in `AppLayout.tsx`. `/today`
  shows one card for each task: `lib/today.ts` decides which, in what order and at most 10 of a kind, and leaves out every product that
  is still to be counted, except for its Count card. The scan pages got another layout, not another way to save: `ListSheet.tsx`,
  `Sheet.tsx` and `useSheet.ts` hold the card and the list, `ModeBar.tsx` the five modes (`lib/modes.ts`: + starts with Stock out, a list
  with items asks before another mode). A swipe never changes stock. The super admin moves no stock, so no Today and no +.
- Clinic 10, counts (branch `clinic-10-fix`, migration `028_count_between.sql`): what the independent tests of counts found. The rules are in `context.md`
  ("A count …"): a number between the two right ones while a write-off waits, small differences that add up over 7 days, counts that staff take back
  (`counted_twice`), and pieces of an open transfer that somebody counts (`closed`, `of_transfer`). `countRandom.test.js` knows all of them; a new
  rule about counts goes into its model first. A site that counted while a transfer was open counts the product again after each step that
  moves its pieces (`count_tasks.asked_at`, `countAgain.test.js`); until then Invex can be wrong there.
  - 028 is **not applied on Supabase**. It goes before the code, after 026 and 027, by whoever owns the database: `psql -v ON_ERROR_STOP=1
    -d "<connection string>" -f database/migrations/028_count_between.sql`. When 026 runs again later, 028 has to run again after it.
  A list that is not saved survives a closed app (`lib/offline/drafts.ts`): it is in the store `meta` under `list …`, with its owner, no
  photos, no PIN and no stock numbers. Saving takes it away in the same step as the record is kept (`addEntry`, `settle` puts a refused one
  back); one tab keeps them (the lock `invex-lists`); a request for stock keeps its submission key. A task of another site changes the
  site of an admin's device only until its page is left (`lib/detour.ts`).
- Import (part 10): for a product that exists it only adds pieces; price, unit, levels, and whether it keeps lots stay (`importModel.saveRows`),
  and `whatStays` in `lib/importRows.ts` says at the row what the file has instead. When more came with a transfer than was sent, both sites
  get the product on their list until they counted it (`countModel.ask`), and the review closes when both have counted it. `lib/detour.ts`: "Count this item"
  changes the site of the device only until that count is left. `helpNames.test.js` checks every button that the help names.
- Clinic 10, fixes after the hard tests (branch `clinic-10-fix2`, on top of 9b, no new migration): a database that misses a migration
  from 018 on is named in the log and on System, `/api/health` is 503 `UPDATING` and the sign-in page says so (`systemModel.MIGRATIONS`).
  020 run again changes no function or rule that a later file made; 022 to 025 run again say in a NOTICE which files have to follow
  (`migrationAgain.test.js`). Old times without a zone are read in the database's zone (`utils/dbTime.js`). Transfers have a period
  (the day sent, or asked for) on the Done tab and in their file. What an unknown account or iPad left on a device is handed in by an
  admin who signs in there (`made_as`). A held record of a deleted site says to record it elsewhere and refuse it.
- Evening check (branch `evening-check`, no new migration; 026 now starts with `daily_counts` 0, and no database outside development had it
  yet). Staff do not count every day: from 5 PM Manila time `EveningCheck.tsx` asks everybody once whether everything is recorded
  (`lib/evening.ts`; kept on the device per `ownerId`, so it works offline). It waits on pages with a camera or a Save bar and behind
  any open dialog. On a phone the Today cards are as tall as what is in them, with the next one in view; only the last item fills the
  screen, so that the last tasks can still come to the top. Stock and Restock rows are compact grids there (`stock.css`).
- Clinic 12, nothing twice (branch `clinic-12-no-doubles`, no migration): the same stock in, stock out or sending entered as two records, by one person
  or on two devices without a connection, is noticed before the stock moves (`backend/services/entered.js`, rules in `context.md`). Whoever is at the
  screen is asked (`EnteredBefore.tsx`), a later one waits in To review. The hour and the 12 hours are `NEAR` and `LIST`, in that file and in
  `frontend/src/lib/offline/entered.ts`: change both (`entered.test.js` compares them). Other tests record the same again on purpose, so
  `database/tests/api.js` lets that pass; `noDoubles(true)` turns the check on. One question is about one part of the list (`asOne` in `useSaveList.ts`).
  What an admin answers goes before the answers in the record itself, of which 100 are kept (`toldOf` in `syncService.js`).

last Claude session: 2026-12-04 (system documentation; local main fast-forwarded to ad4238d, notes folded in)
