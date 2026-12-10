# Invex

Inventory for a business with several locations: products, stock per location, batches with expiry dates,
stock-in / stock-out / transfer orders, stock corrections, alerts, reports, a stock forecast, and **Ask Invex**,
a question box that answers from the data.

Built for an Advanced Database course, so a lot of the work lives in PostgreSQL: stored procedures, triggers,
an audit trail, views and a read-only role.

## Stack

| Part | What |
|---|---|
| Backend | Node.js + Express (`server.js`, `backend/`) |
| Database | PostgreSQL, schema `invex` (`database/`). The team shares one database on Supabase. |
| Frontend | React + Vite + TypeScript (`frontend/`). |
| Sign-in | Supabase Auth when it is configured, otherwise the backend's own JWT |
| AI | Groq, for Ask Invex and the forecast summaries. Optional: without a key those two features are off. |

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

Never commit a `.env` file. `backend/.env.example` explains every setting.

## Test the API with Swagger

With the backend running, open [Swagger UI](http://localhost:3000/api-docs/). Expand
`GET /health` and select **Try it out** → **Execute** to check the connection.
The OpenAPI server already includes the `/api` prefix.

For protected endpoints, execute `POST /auth/login` with an Invex test account,
copy the response's `token` into **Authorize**, and then execute the endpoint.
Swagger uses the account's existing role and location permissions. Write requests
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
| 009 | Reporting views: audit trail, low stock, expiring batches |
| 010 | Forecast: `fn_avg_daily_usage`, `vw_stock_forecast` |
| 011 – 013 | Ask Invex: `fn_top_movers`, question memory, the `ask_v_*` views, the read-only `invex_ask_reader` login |
| 014 | Batch quantities catch up with stock; `vw_batch_drift` |
| 015 | The five stock procedures, batch rules as database functions, `fn_validate_stock_out` |
| 016 | The four report and lookup functions: `fn_get_available_stock`, `fn_calculate_order_total`, `fn_get_low_stock`, `fn_get_expiring_batches` |
| 017 | The `ask_v_*` views become security barriers |
| 018 | Drops `idx_batches_expiry`, a copy of `idx_invex_batches_expiry` |

To set up an empty database: `pnpm db:migrate:supabase` (it reads `backend/.env`; despite the name it works on any
PostgreSQL). Later migrations are applied one file at a time by whoever owns the shared database.

### Stored procedures

The app calls these through `backend/src/utils/callProcedure.js`. None of them commits; the caller's transaction
does, so a refusal undoes everything.

| Procedure | Used by |
|---|---|
| `sp_process_stock_in` | `POST /api/orders` with `order_type: IN` |
| `sp_process_stock_out` | `POST /api/orders` with `order_type: OUT` |
| `sp_transfer_stock` | `POST /api/transfers` |
| `sp_adjust_stock` | `POST /api/adjustments`, the quick stock edits on the Products page, stock import on the Locations page |
| `sp_soft_delete_product` | `DELETE /api/products/:id` |

Undoing an order or an adjustment, a TRANSFER order and the CSV product import still move stock in JavaScript
(`backend/src/models/stockModel.js`), using the same database functions for batches.

### Audit trail

Every insert, update and delete on `products`, `product_stock`, `orders`, `stock_adjustments` and `users` writes a row
to `audit_logs` with the old and new values and who did it. The author is the signed-in user: the backend sets
`app.user_id` for each transaction (`backend/src/utils/transaction.js`, `backend/src/config/db.js`).

## Tests

```bash
pnpm test
```

Needs a local PostgreSQL (`psql`, `createdb`, `dropdb` on the path). Every run rebuilds a throwaway database called
`invex_test` from `database/database.sql` and the migrations. It never touches Supabase.

Other checks, against a running server: `scripts/smoke-test.sh` and `node scripts/run-postman.js` (see `.env.example`).

## Layout

```
server.js               starts the HTTP server and the alert checks
backend/routes          every request the API accepts, and who may make it
backend/middleware      sign-in, role and location checks, uploads, errors
backend/controllers     one handler per request
backend/models          SQL for each kind of record
backend/services        alerts, Ask Invex, forecast, Groq, Supabase Auth
backend/src             app setup, config, shared helpers (transactions, procedures, stock rules)
database/               schema, migrations, tests
frontend/src            the React app
scripts/                checks, evaluation runs and one-off setup scripts
```

## Roles

| Role | Can |
|---|---|
| `super_admin` | Everything, every location; sees prices and the audit trail |
| `sub_admin` | Full inventory work at their own location |
| `staff` | Read and day-to-day stock work at their own location |

A new account can do nothing until a super admin gives it a location. That assignment is the approval step.
