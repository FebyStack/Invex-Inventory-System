-- 019: roles, sites and sign-in for the clinic.
--   1. Roles become super_admin, admin (was sub_admin, works at every site) and staff (own site only).
--   2. users.disabled_at: accounts are disabled, no longer deleted.
--   3. invex.sessions: one row per signed-in device. invex.sign_in_tries: wrong sign-ins per account and network.
--   4. notifications.location_id: a low-stock alert belongs to one site.
--   5. One code per product (products.sku). product_stock.location_sku goes, after every view and function that read
--      it is rebuilt. A stock row now exists only where a product has been stocked, so the triggers that gave every
--      product a 0 row at every site go too, with the 0 rows they made.
--   6. Ask's money views open to admins as well.
-- Per-site codes that differ from the product's own code are not kept.
-- Do not run 002 or 004 again after this file: they would bring back the old column and the old roles
-- (scripts/migrate-supabase.js refuses to).
-- One transaction, giving up after 5s of waiting for a lock (see 005). Idempotent.
-- Run it together with deploying the code that uses it: the older code reads location_sku.
-- Tests: database/tests/migration019.test.js (pnpm test).

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------- roles and accounts

ALTER TABLE invex.users DROP CONSTRAINT IF EXISTS users_role_check;
UPDATE invex.users SET role = 'admin', location_id = NULL WHERE role = 'sub_admin';
ALTER TABLE invex.users
    ADD CONSTRAINT users_role_check CHECK (role IN ('super_admin', 'admin', 'staff')),
    ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ;

-- ---------------------------------------------------------------- sign-in

-- token_hash is the sha256 of the token in the browser's cookie; the token itself is never stored.
CREATE TABLE IF NOT EXISTS invex.sessions (
    id           SERIAL       PRIMARY KEY,
    user_id      INTEGER      NOT NULL REFERENCES invex.users(id) ON DELETE CASCADE,
    token_hash   CHAR(64)     NOT NULL UNIQUE,
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
    expires_at   TIMESTAMPTZ  NOT NULL DEFAULT now() + INTERVAL '30 days',
    ended_at     TIMESTAMPTZ,
    user_agent   VARCHAR(200)
);
CREATE INDEX IF NOT EXISTS idx_sessions_open ON invex.sessions (user_id) WHERE ended_at IS NULL;

-- account_hash is the sha256 of the account's id, or of what was typed when no account has that name: people sometimes
-- type their password there. One more row per address counts every account together (backend/models/signInTryModel.js).
-- The row counts until reset_at, then starts again.
CREATE TABLE IF NOT EXISTS invex.sign_in_tries (
    account_hash CHAR(64)    NOT NULL,
    ip           VARCHAR(45) NOT NULL,
    tries        SMALLINT    NOT NULL DEFAULT 1,
    reset_at     TIMESTAMPTZ NOT NULL DEFAULT now() + INTERVAL '15 minutes',
    PRIMARY KEY (account_hash, ip)
);

REVOKE ALL ON invex.sessions, invex.sign_in_tries FROM PUBLIC;

-- ---------------------------------------------------------------- alerts per site

ALTER TABLE invex.notifications ADD COLUMN IF NOT EXISTS location_id INTEGER REFERENCES invex.locations(id);

-- ---------------------------------------------------------------- one product code

DROP TRIGGER IF EXISTS trg_seed_stock_on_location_insert ON invex.locations;
DROP TRIGGER IF EXISTS trg_seed_stock_on_product_insert ON invex.products;
DROP FUNCTION IF EXISTS invex.seed_stock_for_new_location();
DROP FUNCTION IF EXISTS invex.seed_stock_for_new_product();

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'invex' AND table_name = 'product_stock' AND column_name = 'location_sku') THEN
        DELETE FROM invex.product_stock WHERE location_sku IS NULL AND quantity = 0;
    END IF;
END $$;

-- 002, without the two per-site codes. (CREATE OR REPLACE cannot drop columns.)
DROP VIEW IF EXISTS invex.transfer_log_details;
CREATE VIEW invex.transfer_log_details AS
SELECT
    t.id,
    t.quantity,
    t.notes,
    t.transferred_at,

    -- Product
    p.id                AS product_id,
    p.name              AS product_name,
    p.sku               AS product_sku,
    p.unit_of_measure,

    -- From location
    fl.id               AS from_location_id,
    fl.name             AS from_location_name,
    fl.code             AS from_location_code,
    fl.color            AS from_location_color,

    -- To location
    tl.id               AS to_location_id,
    tl.name             AS to_location_name,
    tl.code             AS to_location_code,
    tl.color            AS to_location_color,

    -- User who performed the transfer
    u.id                AS transferred_by_id,
    u.full_name         AS transferred_by_name,

    -- Batch info (nullable)
    pb.batch_no,
    pb.expiry_date      AS batch_expiry_date,

    -- Stock levels at both locations at time of query
    ps_from.quantity    AS current_stock_at_source,
    ps_to.quantity      AS current_stock_at_destination

FROM invex.location_transfer_logs t
JOIN invex.products p               ON p.id  = t.product_id
JOIN invex.locations fl             ON fl.id = t.from_location_id
JOIN invex.locations tl             ON tl.id = t.to_location_id
JOIN invex.users u                  ON u.id  = t.transferred_by
LEFT JOIN invex.product_batches pb  ON pb.id = t.batch_id
LEFT JOIN invex.product_stock ps_from
    ON ps_from.product_id  = t.product_id
   AND ps_from.location_id = t.from_location_id
LEFT JOIN invex.product_stock ps_to
    ON ps_to.product_id  = t.product_id
   AND ps_to.location_id = t.to_location_id
WHERE t.is_deleted = FALSE;

-- 010
CREATE OR REPLACE VIEW invex.vw_stock_forecast AS
WITH usage AS (
  SELECT p.id AS product_id, p.sku, p.name AS product_name,
         p.unit_of_measure, l.id AS location_id, l.name AS location_name,
         ps.quantity AS on_hand, p.reorder_level,
         invex.fn_avg_daily_usage(p.id, l.id) AS avg_daily_usage,
         recent.today, recent.first_out_on, recent.usage_last_14, recent.usage_prev_14
  FROM invex.active_products p
  JOIN invex.product_stock ps ON ps.product_id = p.id
  JOIN invex.locations l ON l.id = ps.location_id AND NOT l.is_deleted
  CROSS JOIN LATERAL (
    SELECT t.today, MIN(d.day) AS first_out_on,
           COALESCE(SUM(d.quantity) FILTER (WHERE d.day > t.today - 14), 0) AS usage_last_14,
           COALESCE(SUM(d.quantity) FILTER (WHERE d.day BETWEEN t.today - 27 AND t.today - 14), 0) AS usage_prev_14
    FROM (SELECT (now() AT TIME ZONE 'Asia/Manila')::date AS today) t
    LEFT JOIN (
      SELECT ((o.order_date AT TIME ZONE current_setting('TimeZone')) AT TIME ZONE 'Asia/Manila')::date AS day, i.quantity
      FROM invex.orders o
      JOIN invex.order_items i ON i.order_id = o.id AND NOT i.is_deleted
      WHERE o.order_type = 'OUT' AND NOT o.is_deleted
        AND o.source_location_id = l.id AND i.product_id = p.id
    ) d ON d.day <= t.today
    GROUP BY t.today
  ) recent
), remaining AS (
  SELECT *, FLOOR(on_hand / NULLIF(avg_daily_usage, 0))::integer AS days_left
  FROM usage
)
SELECT product_id, sku, product_name, unit_of_measure, location_id, location_name,
       on_hand, reorder_level, avg_daily_usage, days_left,
       today + days_left AS runs_out_on, usage_last_14, usage_prev_14,
       CASE
         WHEN avg_daily_usage IS NULL OR first_out_on > today - 27 THEN NULL
         WHEN usage_last_14 > usage_prev_14 * 1.25 THEN 'up'
         WHEN usage_last_14 < usage_prev_14 * 0.75 THEN 'down'
         ELSE 'steady'
       END AS trend
FROM remaining;

-- 012, with money open to admins. The WITH option is repeated because CREATE OR REPLACE would reset it.
CREATE OR REPLACE VIEW invex.ask_v_stock WITH (security_barrier) AS
SELECT p.name AS product, p.sku, c.name AS category, l.name AS location,
       ps.quantity AS on_hand, p.reorder_level, p.unit_of_measure
  FROM invex.product_stock ps
  JOIN invex.products p ON p.id = ps.product_id AND p.is_deleted = FALSE
  JOIN invex.locations l ON l.id = ps.location_id AND l.is_deleted = FALSE
  LEFT JOIN invex.categories c ON c.id = p.category_id AND c.is_deleted = FALSE
 WHERE (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR ps.location_id = NULLIF(current_setting('ask.location_id', true), '')::int);

CREATE OR REPLACE VIEW invex.ask_v_products WITH (security_barrier) AS
SELECT p.name AS product, p.sku, c.name AS category, p.unit_of_measure, p.reorder_level, p.track_expiry
  FROM invex.products p
  LEFT JOIN invex.categories c ON c.id = p.category_id AND c.is_deleted = FALSE
 WHERE p.is_deleted = FALSE
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR EXISTS (SELECT 1 FROM invex.product_stock ps
                    WHERE ps.product_id = p.id
                      AND ps.location_id = NULLIF(current_setting('ask.location_id', true), '')::int));

CREATE OR REPLACE VIEW invex.ask_v_stock_value WITH (security_barrier) AS
SELECT p.name AS product, l.name AS location, ps.quantity AS on_hand, p.unit_price,
       ps.quantity * p.unit_price AS stock_value
  FROM invex.product_stock ps
  JOIN invex.products p ON p.id = ps.product_id AND p.is_deleted = FALSE
  JOIN invex.locations l ON l.id = ps.location_id AND l.is_deleted = FALSE
 WHERE current_setting('ask.role', true) IN ('super_admin', 'admin')
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR ps.location_id = NULLIF(current_setting('ask.location_id', true), '')::int);

CREATE OR REPLACE VIEW invex.ask_v_order_value WITH (security_barrier) AS
SELECT o.order_date, o.order_type, o.reference_no, sl.name AS from_location, dl.name AS to_location,
       COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS total_value
  FROM invex.orders o
  LEFT JOIN invex.locations sl ON sl.id = o.source_location_id
  LEFT JOIN invex.locations dl ON dl.id = o.destination_location_id
  LEFT JOIN invex.order_items oi ON oi.order_id = o.id AND oi.is_deleted = FALSE
 WHERE current_setting('ask.role', true) IN ('super_admin', 'admin')
   AND o.is_deleted = FALSE
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR o.source_location_id = NULLIF(current_setting('ask.location_id', true), '')::int
        OR o.destination_location_id = NULLIF(current_setting('ask.location_id', true), '')::int)
 GROUP BY o.id, sl.name, dl.name;

CREATE OR REPLACE VIEW invex.ask_v_suppliers WITH (security_barrier) AS
SELECT s.name AS supplier, p.name AS product
  FROM invex.products p
  JOIN invex.suppliers s ON s.id = p.supplier_id AND s.is_deleted = FALSE
 WHERE current_setting('ask.role', true) IN ('super_admin', 'admin')
   AND p.is_deleted = FALSE;

-- 012
CREATE OR REPLACE FUNCTION invex.fn_top_movers(
    p_location_id INTEGER,
    p_days        INTEGER DEFAULT 30,
    p_limit       INTEGER DEFAULT 10,
    p_slowest     BOOLEAN DEFAULT FALSE
)
RETURNS TABLE (
    product_id    INTEGER,
    sku           VARCHAR,
    product_name  VARCHAR,
    location_id   INTEGER,
    location_name VARCHAR,
    units_out     BIGINT,
    on_hand       INTEGER
)
LANGUAGE sql STABLE SET search_path = '' AS $$
    SELECT m.* FROM (
    SELECT p.id AS product_id, p.sku, p.name AS product_name, l.id AS location_id, l.name AS location_name,
           COALESCE((
               SELECT SUM(oi.quantity)
                 FROM invex.order_items oi
                 JOIN invex.orders o ON o.id = oi.order_id
                WHERE oi.product_id = p.id
                  AND oi.is_deleted = FALSE
                  AND o.is_deleted = FALSE
                  AND o.order_type = 'OUT'
                  AND o.source_location_id = l.id
                  AND o.order_date::date > (now() AT TIME ZONE 'Asia/Manila')::date - p_days
           ), 0)::BIGINT AS units_out,
           ps.quantity AS on_hand
      FROM invex.active_products p
      JOIN invex.product_stock ps ON ps.product_id = p.id
      JOIN invex.locations l ON l.id = ps.location_id AND l.is_deleted = FALSE
     WHERE p_location_id IS NULL OR ps.location_id = p_location_id
    ) m
     ORDER BY CASE WHEN p_slowest THEN m.units_out ELSE -m.units_out END, m.product_name, m.location_name
     LIMIT p_limit;
$$;

-- 016
CREATE OR REPLACE FUNCTION invex.fn_get_low_stock(p_location_id INTEGER DEFAULT NULL)
RETURNS TABLE (
    product_id    INTEGER,
    sku           VARCHAR,
    product_name  VARCHAR,
    location_name VARCHAR,
    current_stock INTEGER,
    reorder_level INTEGER
)
LANGUAGE sql STABLE AS $$
    SELECT p.id,
           p.sku::VARCHAR,
           p.name::VARCHAR,
           l.name::VARCHAR,
           ps.quantity::INTEGER,
           p.reorder_level::INTEGER
      FROM invex.active_products p
      JOIN invex.product_stock ps
        ON ps.product_id = p.id
       AND (p_location_id IS NULL OR ps.location_id = p_location_id)
      JOIN invex.locations l
        ON l.id = ps.location_id
       AND l.is_deleted = FALSE
     WHERE p.reorder_level > 0
       AND ps.quantity <= p.reorder_level
     ORDER BY (ps.quantity - p.reorder_level) ASC, p.name ASC;
$$;

CREATE OR REPLACE FUNCTION invex.fn_get_expiring_batches(p_days INTEGER DEFAULT 30, p_location_id INTEGER DEFAULT NULL)
RETURNS TABLE (
    id                INTEGER,
    product_id        INTEGER,
    location_id       INTEGER,
    batch_no          VARCHAR,
    sku               VARCHAR,
    product_name      VARCHAR,
    location_name     VARCHAR,
    quantity          INTEGER,
    expiry_date       DATE,
    received_date     DATE,
    created_at        TIMESTAMP,
    today             DATE,
    days_until_expiry INTEGER
)
LANGUAGE sql STABLE AS $$
    SELECT pb.id,
           pb.product_id,
           pb.location_id,
           pb.batch_no::VARCHAR,
           p.sku::VARCHAR,
           p.name::VARCHAR,
           l.name::VARCHAR,
           pb.quantity,
           pb.expiry_date,
           pb.received_date,
           pb.created_at::TIMESTAMP,
           CURRENT_DATE,
           (pb.expiry_date - CURRENT_DATE)::INTEGER
      FROM invex.product_batches pb
      JOIN invex.products p ON p.id = pb.product_id
      JOIN invex.locations l ON l.id = pb.location_id
     WHERE pb.is_deleted = FALSE
       AND p.is_deleted = FALSE
       AND (p_location_id IS NULL OR pb.location_id = p_location_id)
       AND pb.expiry_date <= CURRENT_DATE + p_days
     ORDER BY pb.expiry_date ASC;
$$;

DROP INDEX IF EXISTS invex.idx_invex_product_stock_location_sku;
ALTER TABLE invex.product_stock DROP COLUMN IF EXISTS location_sku;

-- Names and codes that differ only in capitals are the same one. A database that already has such a pair keeps it; the
-- code refuses new ones either way.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM invex.users GROUP BY lower(username) HAVING count(*) > 1) THEN
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON invex.users (lower(username));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM invex.products GROUP BY lower(sku) HAVING count(*) > 1) THEN
        CREATE UNIQUE INDEX IF NOT EXISTS idx_products_sku_lower ON invex.products (lower(sku));
    END IF;
END $$;

-- The screens say "site" now.
UPDATE invex.reason_codes SET description = REPLACE(description, 'location', 'site')
 WHERE code IN ('TRANSFER_OUT', 'TRANSFER_IN', 'GLOBAL_ADJUST', 'RECEIVE', 'TRANSFER') AND description LIKE '%location%';

-- ---------------------------------------------------------------- who may read the new things

-- anon / authenticated exist on Supabase, not on a local database.
DO $$
DECLARE
  api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    EXECUTE format('REVOKE ALL ON invex.sessions, invex.sign_in_tries, invex.transfer_log_details FROM %I', api_role);
  END LOOP;
END $$;

COMMIT;
