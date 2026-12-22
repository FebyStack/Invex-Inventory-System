-- 021: what a product looks like and what is printed on it.
--   1. products: strength, form, maker, is_controlled (always scan the barcode), front_text and back_text (what the photos
--      say, to recognize the product later). New products track lot and expiry and have price 0 unless told otherwise;
--      existing rows keep what they have.
--   2. invex.product_photos: one front and one back photo per product, the only pictures Invex keeps. No audit trigger on
--      purpose: the audit trail must never hold a picture.
--   3. invex.product_barcodes: a code belongs to one product. pack_size is how many pieces are inside, NULL while nobody
--      was asked. Deleting a product frees its codes.
--   4. invex.photo_reads: one row per photo reading by AI, to stay under the daily limit. No picture and no text from it.
--   5. Views and functions that show a product by name show its strength with it (invex.fn_product_label).
-- One transaction, giving up after 5s of waiting for a lock (see 005). Idempotent.
-- Run it BEFORE deploying the code that uses it; the older code keeps working.
-- Tests: database/tests/migration021.test.js, products.test.js, photoReads.test.js (pnpm test).

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE invex.products
    ADD COLUMN IF NOT EXISTS strength      VARCHAR(60),
    ADD COLUMN IF NOT EXISTS form          VARCHAR(60),
    ADD COLUMN IF NOT EXISTS maker         VARCHAR(100),
    ADD COLUMN IF NOT EXISTS is_controlled BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS front_text    TEXT,
    ADD COLUMN IF NOT EXISTS back_text     TEXT,
    ALTER COLUMN track_expiry SET DEFAULT TRUE,
    ALTER COLUMN unit_price   SET DEFAULT 0;

-- SELECT * is fixed when a view is made, so it is made again to have the new columns.
CREATE OR REPLACE VIEW invex.active_products AS
SELECT * FROM invex.products WHERE is_deleted = FALSE;

-- ---------------------------------------------------------------- photos

CREATE TABLE IF NOT EXISTS invex.product_photos (
    product_id INTEGER     NOT NULL REFERENCES invex.products(id) ON DELETE CASCADE,
    side       VARCHAR(5)  NOT NULL CHECK (side IN ('front', 'back')),
    image      BYTEA       NOT NULL,
    thumb      BYTEA       NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(), -- also the photo's version, so never the same twice
    updated_by INTEGER     REFERENCES invex.users(id) ON DELETE SET NULL,
    PRIMARY KEY (product_id, side)
);
-- A JPEG does not get smaller: do not try.
ALTER TABLE invex.product_photos ALTER COLUMN image SET STORAGE EXTERNAL, ALTER COLUMN thumb SET STORAGE EXTERNAL;

-- ---------------------------------------------------------------- barcodes

-- code is what backend/src/utils/barcode.js makes of a scan: 14 digits for a product number, else the text itself.
CREATE TABLE IF NOT EXISTS invex.product_barcodes (
    id         SERIAL       PRIMARY KEY,
    product_id INTEGER      NOT NULL REFERENCES invex.products(id) ON DELETE CASCADE,
    code       VARCHAR(100) NOT NULL UNIQUE,
    pack_size  INTEGER      CHECK (pack_size > 0),
    created_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
    created_by INTEGER      REFERENCES invex.users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_product_barcodes_product ON invex.product_barcodes (product_id);

DROP TRIGGER IF EXISTS trg_audit_product_barcodes ON invex.product_barcodes;
CREATE TRIGGER trg_audit_product_barcodes
AFTER INSERT OR UPDATE OR DELETE ON invex.product_barcodes
FOR EACH ROW EXECUTE FUNCTION invex.fn_audit_row();

CREATE OR REPLACE FUNCTION invex.fn_free_barcodes()
RETURNS TRIGGER AS $$
BEGIN
    DELETE FROM invex.product_barcodes WHERE product_id = NEW.id;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_products_free_barcodes ON invex.products;
CREATE TRIGGER trg_products_free_barcodes
AFTER UPDATE OF is_deleted ON invex.products
FOR EACH ROW WHEN (NEW.is_deleted AND NOT OLD.is_deleted) EXECUTE FUNCTION invex.fn_free_barcodes();

-- ---------------------------------------------------------------- photo readings

-- outcome: 'started' until the answer is there, then 'ok', 'limit' (Groq refused, does not count), 'timeout' or 'unavailable'.
CREATE TABLE IF NOT EXISTS invex.photo_reads (
    id         SERIAL      PRIMARY KEY,
    user_id    INTEGER     REFERENCES invex.users(id) ON DELETE SET NULL,
    purpose    VARCHAR(20) NOT NULL CHECK (purpose IN ('product', 'scan')),
    outcome    VARCHAR(20) NOT NULL DEFAULT 'started',
    ms         INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_photo_reads_created_at ON invex.photo_reads (created_at);

-- ---------------------------------------------------------------- names with their strength

-- "Dermavex 250 mg": for every place that shows only a name, so two strengths can be told apart. Fits where p.name did;
-- a name too long for that is cut, the strength never.
CREATE OR REPLACE FUNCTION invex.fn_product_label(p_name VARCHAR, p_strength VARCHAR)
RETURNS VARCHAR
LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN p_strength IS NULL THEN p_name ELSE left(p_name, 99 - length(p_strength)) || ' ' || p_strength END;
$$;
REVOKE ALL ON FUNCTION invex.fn_product_label(VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION invex.fn_product_label(VARCHAR, VARCHAR) TO invex_ask_reader; -- the ask_v_ views below use it

-- From here on only the product's name changes. 019:
CREATE OR REPLACE VIEW invex.transfer_log_details AS
SELECT
    t.id,
    t.quantity,
    t.notes,
    t.transferred_at,

    -- Product
    p.id                AS product_id,
    invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product_name,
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

CREATE OR REPLACE VIEW invex.vw_stock_forecast AS
WITH usage AS (
  SELECT p.id AS product_id, p.sku, invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product_name,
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

-- 012 and 019
CREATE OR REPLACE VIEW invex.ask_v_stock WITH (security_barrier) AS
SELECT invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product, p.sku, c.name AS category, l.name AS location,
       ps.quantity AS on_hand, p.reorder_level, p.unit_of_measure
  FROM invex.product_stock ps
  JOIN invex.products p ON p.id = ps.product_id AND p.is_deleted = FALSE
  JOIN invex.locations l ON l.id = ps.location_id AND l.is_deleted = FALSE
  LEFT JOIN invex.categories c ON c.id = p.category_id AND c.is_deleted = FALSE
 WHERE (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR ps.location_id = NULLIF(current_setting('ask.location_id', true), '')::int);

CREATE OR REPLACE VIEW invex.ask_v_products WITH (security_barrier) AS
SELECT invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product, p.sku, c.name AS category, p.unit_of_measure, p.reorder_level, p.track_expiry
  FROM invex.products p
  LEFT JOIN invex.categories c ON c.id = p.category_id AND c.is_deleted = FALSE
 WHERE p.is_deleted = FALSE
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR EXISTS (SELECT 1 FROM invex.product_stock ps
                    WHERE ps.product_id = p.id
                      AND ps.location_id = NULLIF(current_setting('ask.location_id', true), '')::int));

CREATE OR REPLACE VIEW invex.ask_v_order_lines WITH (security_barrier) AS
SELECT o.order_date, o.order_type, o.reference_no, invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product, oi.quantity,
       sl.name AS from_location, dl.name AS to_location
  FROM invex.order_items oi
  JOIN invex.orders o ON o.id = oi.order_id AND o.is_deleted = FALSE
  JOIN invex.products p ON p.id = oi.product_id AND p.is_deleted = FALSE
  LEFT JOIN invex.locations sl ON sl.id = o.source_location_id
  LEFT JOIN invex.locations dl ON dl.id = o.destination_location_id
 WHERE oi.is_deleted = FALSE
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR o.source_location_id = NULLIF(current_setting('ask.location_id', true), '')::int
        OR o.destination_location_id = NULLIF(current_setting('ask.location_id', true), '')::int);

CREATE OR REPLACE VIEW invex.ask_v_batches WITH (security_barrier) AS
SELECT invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product, pb.batch_no, l.name AS location, pb.quantity, pb.expiry_date,
       (pb.expiry_date - (now() AT TIME ZONE 'Asia/Manila')::date)::int AS days_until_expiry
  FROM invex.product_batches pb
  JOIN invex.products p ON p.id = pb.product_id AND p.is_deleted = FALSE
  JOIN invex.locations l ON l.id = pb.location_id AND l.is_deleted = FALSE
 WHERE pb.is_deleted = FALSE
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR pb.location_id = NULLIF(current_setting('ask.location_id', true), '')::int);

CREATE OR REPLACE VIEW invex.ask_v_adjustments WITH (security_barrier) AS
SELECT a.adjustment_date AS adjusted_at, invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product, l.name AS location, tl.name AS to_location,
       a.adjustment_type, a.quantity_change AS quantity, rc.code AS reason_code
  FROM invex.stock_adjustments a
  JOIN invex.products p ON p.id = a.product_id AND p.is_deleted = FALSE
  JOIN invex.locations l ON l.id = a.location_id AND l.is_deleted = FALSE
  LEFT JOIN invex.locations tl ON tl.id = a.to_location_id
  LEFT JOIN invex.reason_codes rc ON rc.id = a.reason_code_id
 WHERE a.is_deleted = FALSE
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR a.location_id = NULLIF(current_setting('ask.location_id', true), '')::int
        OR a.to_location_id = NULLIF(current_setting('ask.location_id', true), '')::int);

CREATE OR REPLACE VIEW invex.ask_v_stock_value WITH (security_barrier) AS
SELECT invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product, l.name AS location, ps.quantity AS on_hand, p.unit_price,
       ps.quantity * p.unit_price AS stock_value
  FROM invex.product_stock ps
  JOIN invex.products p ON p.id = ps.product_id AND p.is_deleted = FALSE
  JOIN invex.locations l ON l.id = ps.location_id AND l.is_deleted = FALSE
 WHERE current_setting('ask.role', true) IN ('super_admin', 'admin')
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR ps.location_id = NULLIF(current_setting('ask.location_id', true), '')::int);

CREATE OR REPLACE VIEW invex.ask_v_suppliers WITH (security_barrier) AS
SELECT s.name AS supplier, invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product
  FROM invex.products p
  JOIN invex.suppliers s ON s.id = p.supplier_id AND s.is_deleted = FALSE
 WHERE current_setting('ask.role', true) IN ('super_admin', 'admin')
   AND p.is_deleted = FALSE;

-- 019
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
    SELECT p.id AS product_id, p.sku, invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product_name, l.id AS location_id, l.name AS location_name,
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
           invex.fn_product_label(p.name, p.strength),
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
           invex.fn_product_label(p.name, p.strength),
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

-- ---------------------------------------------------------------- who may use the new tables

REVOKE ALL ON invex.product_photos, invex.product_barcodes, invex.photo_reads FROM PUBLIC;

-- Supabase's API roles too, by name (as 010 does), in case default privileges on invex ever grant them.
DO $$
DECLARE
  api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    EXECUTE format('REVOKE ALL ON invex.product_photos, invex.product_barcodes, invex.photo_reads FROM %I', api_role);
    EXECUTE format('REVOKE ALL ON SEQUENCE invex.product_barcodes_id_seq, invex.photo_reads_id_seq FROM %I', api_role);
    EXECUTE format('REVOKE ALL ON FUNCTION invex.fn_product_label(varchar, varchar) FROM %I', api_role);
  END LOOP;
END $$;

COMMIT;
