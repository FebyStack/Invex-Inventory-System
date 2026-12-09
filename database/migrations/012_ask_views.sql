-- 012: Ask Invex layer 3. AI-written SELECTs run as invex_ask_reader, which can read only these views.
-- Each view keeps itself to the asker's location (ask.location_id, empty = every location) and hides soft-deleted rows.
-- security_barrier keeps the location filter ahead of the asker's own WHERE (017 says why).
-- Money views also need ask.role = 'super_admin'. The app sets both with set_config(..., true) inside a READ ONLY
-- transaction (backend/services/askSql.js). Also: Ask's "today" is the Asia/Manila date (fn_top_movers below).
-- Idempotent. Tests: database/tests/askSql.test.js (pnpm test).

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'invex_ask_reader') THEN
        CREATE ROLE invex_ask_reader NOLOGIN;
    END IF;
END $$;
GRANT invex_ask_reader TO CURRENT_USER;
GRANT USAGE ON SCHEMA invex TO invex_ask_reader;

CREATE OR REPLACE VIEW invex.ask_v_stock WITH (security_barrier) AS
SELECT p.name AS product, ps.location_sku AS sku, c.name AS category, l.name AS location,
       ps.quantity AS on_hand, p.reorder_level, p.unit_of_measure
  FROM invex.product_stock ps
  JOIN invex.products p ON p.id = ps.product_id AND p.is_deleted = FALSE
  JOIN invex.locations l ON l.id = ps.location_id AND l.is_deleted = FALSE
  LEFT JOIN invex.categories c ON c.id = p.category_id AND c.is_deleted = FALSE
 WHERE ps.location_sku IS NOT NULL
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR ps.location_id = NULLIF(current_setting('ask.location_id', true), '')::int);

-- Products stocked at the asker's location (every product for every location).
CREATE OR REPLACE VIEW invex.ask_v_products WITH (security_barrier) AS
SELECT p.name AS product, p.sku, c.name AS category, p.unit_of_measure, p.reorder_level, p.track_expiry
  FROM invex.products p
  LEFT JOIN invex.categories c ON c.id = p.category_id AND c.is_deleted = FALSE
 WHERE p.is_deleted = FALSE
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR EXISTS (SELECT 1 FROM invex.product_stock ps
                    WHERE ps.product_id = p.id AND ps.location_sku IS NOT NULL
                      AND ps.location_id = NULLIF(current_setting('ask.location_id', true), '')::int));

CREATE OR REPLACE VIEW invex.ask_v_orders WITH (security_barrier) AS
SELECT o.order_date, o.order_type, o.reference_no, sl.name AS from_location, dl.name AS to_location,
       COUNT(oi.id)::int AS item_count, COALESCE(SUM(oi.quantity), 0)::int AS total_quantity
  FROM invex.orders o
  LEFT JOIN invex.locations sl ON sl.id = o.source_location_id
  LEFT JOIN invex.locations dl ON dl.id = o.destination_location_id
  LEFT JOIN invex.order_items oi ON oi.order_id = o.id AND oi.is_deleted = FALSE
 WHERE o.is_deleted = FALSE
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR o.source_location_id = NULLIF(current_setting('ask.location_id', true), '')::int
        OR o.destination_location_id = NULLIF(current_setting('ask.location_id', true), '')::int)
 GROUP BY o.id, sl.name, dl.name;

CREATE OR REPLACE VIEW invex.ask_v_order_lines WITH (security_barrier) AS
SELECT o.order_date, o.order_type, o.reference_no, p.name AS product, oi.quantity,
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
SELECT p.name AS product, pb.batch_no, l.name AS location, pb.quantity, pb.expiry_date,
       (pb.expiry_date - (now() AT TIME ZONE 'Asia/Manila')::date)::int AS days_until_expiry
  FROM invex.product_batches pb
  JOIN invex.products p ON p.id = pb.product_id AND p.is_deleted = FALSE
  JOIN invex.locations l ON l.id = pb.location_id AND l.is_deleted = FALSE
 WHERE pb.is_deleted = FALSE
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR pb.location_id = NULLIF(current_setting('ask.location_id', true), '')::int);

-- No free-text notes. to_location is set for TRANSFER adjustments.
CREATE OR REPLACE VIEW invex.ask_v_adjustments WITH (security_barrier) AS
SELECT a.adjustment_date AS adjusted_at, p.name AS product, l.name AS location, tl.name AS to_location,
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

CREATE OR REPLACE VIEW invex.ask_v_locations WITH (security_barrier) AS
SELECT l.name AS location, l.code, l.type
  FROM invex.locations l
 WHERE l.is_deleted = FALSE
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR l.id = NULLIF(current_setting('ask.location_id', true), '')::int);

-- Money: super admins only. Empty for anyone else even when queried directly.
CREATE OR REPLACE VIEW invex.ask_v_stock_value WITH (security_barrier) AS
SELECT p.name AS product, l.name AS location, ps.quantity AS on_hand, p.unit_price,
       ps.quantity * p.unit_price AS stock_value
  FROM invex.product_stock ps
  JOIN invex.products p ON p.id = ps.product_id AND p.is_deleted = FALSE
  JOIN invex.locations l ON l.id = ps.location_id AND l.is_deleted = FALSE
 WHERE current_setting('ask.role', true) = 'super_admin'
   AND ps.location_sku IS NOT NULL
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR ps.location_id = NULLIF(current_setting('ask.location_id', true), '')::int);

CREATE OR REPLACE VIEW invex.ask_v_order_value WITH (security_barrier) AS
SELECT o.order_date, o.order_type, o.reference_no, sl.name AS from_location, dl.name AS to_location,
       COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS total_value
  FROM invex.orders o
  LEFT JOIN invex.locations sl ON sl.id = o.source_location_id
  LEFT JOIN invex.locations dl ON dl.id = o.destination_location_id
  LEFT JOIN invex.order_items oi ON oi.order_id = o.id AND oi.is_deleted = FALSE
 WHERE current_setting('ask.role', true) = 'super_admin'
   AND o.is_deleted = FALSE
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR o.source_location_id = NULLIF(current_setting('ask.location_id', true), '')::int
        OR o.destination_location_id = NULLIF(current_setting('ask.location_id', true), '')::int)
 GROUP BY o.id, sl.name, dl.name;

-- Supplier names only: no contact person, phone, email or address.
CREATE OR REPLACE VIEW invex.ask_v_suppliers WITH (security_barrier) AS
SELECT s.name AS supplier, p.name AS product
  FROM invex.products p
  JOIN invex.suppliers s ON s.id = p.supplier_id AND s.is_deleted = FALSE
 WHERE current_setting('ask.role', true) = 'super_admin'
   AND p.is_deleted = FALSE;

GRANT SELECT ON invex.ask_v_stock, invex.ask_v_products, invex.ask_v_orders, invex.ask_v_order_lines,
    invex.ask_v_batches, invex.ask_v_adjustments, invex.ask_v_locations,
    invex.ask_v_stock_value, invex.ask_v_order_value, invex.ask_v_suppliers TO invex_ask_reader;

-- anon / authenticated exist on Supabase, not on a local database.
DO $$
DECLARE
    r TEXT;
BEGIN
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
            EXECUTE format('REVOKE ALL ON invex.ask_v_stock, invex.ask_v_products, invex.ask_v_orders, invex.ask_v_order_lines,
                invex.ask_v_batches, invex.ask_v_adjustments, invex.ask_v_locations,
                invex.ask_v_stock_value, invex.ask_v_order_value, invex.ask_v_suppliers FROM %I', r);
        END IF;
    END LOOP;
END $$;

-- 011's fn_top_movers with "today" as the Asia/Manila date (the database runs on UTC on Supabase).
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
    SELECT p.id AS product_id, ps.location_sku AS sku, p.name AS product_name, l.id AS location_id, l.name AS location_name,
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
      JOIN invex.product_stock ps ON ps.product_id = p.id AND ps.location_sku IS NOT NULL
      JOIN invex.locations l ON l.id = ps.location_id AND l.is_deleted = FALSE
     WHERE p_location_id IS NULL OR ps.location_id = p_location_id
    ) m
     ORDER BY CASE WHEN p_slowest THEN m.units_out ELSE -m.units_out END, m.product_name, m.location_name
     LIMIT p_limit;
$$;
