-- 024: stock that can be used, orders that arrive in parts, and which products may be deleted.
--   1. vw_usable_stock says how much of a product can be used at a site: everything but the lots past their date. The restock
--      list, the forecast, the dashboard and Ask all read it.
--   2. restock_orders stay open until all of it has come or an admin closes them. open_restock_orders leaves out the ones whose
--      expected date was 14 days ago. Being above the low level closes nothing any more (trg_restock_settle goes).
--   3. sp_soft_delete_product refuses while a site has pieces, an order is open or something waits to be reviewed.
--   4. Totals of orders in Ask's views, and of lots in vw_batch_drift, are BIGINT: many records together do not fit an INTEGER.
-- One transaction, giving up after 5s of waiting for a lock (see 005). Idempotent. The older code can run with it.
-- Tests: restock.test.js, forecast.test.js, procedures.test.js, inputChecks.test.js, migration024.test.js (pnpm test).

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------- what can be used

CREATE OR REPLACE VIEW invex.vw_usable_stock AS
SELECT ps.product_id, ps.location_id, ps.quantity AS on_hand, lots.expired, ps.quantity - lots.expired AS usable, ps.low_level, ps.fill_level
  FROM invex.product_stock ps
 CROSS JOIN LATERAL (
       SELECT LEAST(COALESCE(SUM(b.quantity), 0), ps.quantity)::INTEGER AS expired
         FROM invex.product_batches b
        WHERE b.product_id = ps.product_id AND b.location_id = ps.location_id AND NOT b.is_deleted
          AND b.expiry_date < (now() AT TIME ZONE 'Asia/Manila')::date) lots;

-- As in 023, counting from what can be used. days_left ends at 100 years: a date has to come out of it.
CREATE OR REPLACE VIEW invex.vw_stock_forecast AS
WITH usage AS (
  SELECT p.id AS product_id, p.sku, invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product_name,
         p.unit_of_measure, l.id AS location_id, l.name AS location_name,
         ps.on_hand, ps.expired, ps.usable, ps.low_level, ps.fill_level,
         invex.fn_avg_daily_usage(p.id, l.id) AS avg_daily_usage,
         recent.today, recent.first_out_on, recent.usage_last_14, recent.usage_prev_14
  FROM invex.active_products p
  JOIN invex.vw_usable_stock ps ON ps.product_id = p.id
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
  SELECT *, CASE WHEN avg_daily_usage > 0 THEN LEAST(FLOOR(usable / avg_daily_usage), 36500)::integer END AS days_left
  FROM usage
)
SELECT product_id, sku, product_name, unit_of_measure, location_id, location_name,
       on_hand, low_level, fill_level, avg_daily_usage, days_left,
       today + days_left AS runs_out_on, usage_last_14, usage_prev_14,
       CASE
         WHEN avg_daily_usage IS NULL OR first_out_on > today - 27 THEN NULL
         WHEN usage_last_14 > usage_prev_14 * 1.25 THEN 'up'
         WHEN usage_last_14 < usage_prev_14 * 0.75 THEN 'down'
         ELSE 'steady'
       END AS trend,
       expired, usable
FROM remaining;

-- Ask adds these up itself, so on_hand is what can be used and the expired pieces are a column of their own.
CREATE OR REPLACE VIEW invex.ask_v_stock WITH (security_barrier) AS
SELECT invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product, p.sku, c.name AS category, l.name AS location,
       ps.usable AS on_hand, ps.low_level, ps.fill_level, p.unit_of_measure, ps.expired
  FROM invex.vw_usable_stock ps
  JOIN invex.products p ON p.id = ps.product_id AND p.is_deleted = FALSE
  JOIN invex.locations l ON l.id = ps.location_id AND l.is_deleted = FALSE
  LEFT JOIN invex.categories c ON c.id = p.category_id AND c.is_deleted = FALSE
 WHERE (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR ps.location_id = NULLIF(current_setting('ask.location_id', true), '')::int);

-- As in 021; on_hand is what can be used.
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
           ps.usable AS on_hand
      FROM invex.active_products p
      JOIN invex.vw_usable_stock ps ON ps.product_id = p.id
      JOIN invex.locations l ON l.id = ps.location_id AND l.is_deleted = FALSE
     WHERE p_location_id IS NULL OR ps.location_id = p_location_id
    ) m
     ORDER BY CASE WHEN p_slowest THEN m.units_out ELSE -m.units_out END, m.product_name, m.location_name
     LIMIT p_limit;
$$;

-- As in 012, with a total that many pieces fit in. CREATE OR REPLACE cannot change the type of a column.
DROP VIEW IF EXISTS invex.ask_v_orders;
CREATE VIEW invex.ask_v_orders WITH (security_barrier) AS
SELECT o.order_date, o.order_type, o.reference_no, sl.name AS from_location, dl.name AS to_location,
       COUNT(oi.id)::int AS item_count, COALESCE(SUM(oi.quantity), 0)::bigint AS total_quantity
  FROM invex.orders o
  LEFT JOIN invex.locations sl ON sl.id = o.source_location_id
  LEFT JOIN invex.locations dl ON dl.id = o.destination_location_id
  LEFT JOIN invex.order_items oi ON oi.order_id = o.id AND oi.is_deleted = FALSE
 WHERE o.is_deleted = FALSE
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR o.source_location_id = NULLIF(current_setting('ask.location_id', true), '')::int
        OR o.destination_location_id = NULLIF(current_setting('ask.location_id', true), '')::int)
 GROUP BY o.id, sl.name, dl.name;
GRANT SELECT ON invex.ask_v_orders TO invex_ask_reader;

-- ---------------------------------------------------------------- orders on their way

DROP TRIGGER IF EXISTS trg_restock_settle ON invex.product_stock;
DROP TRIGGER IF EXISTS trg_restock_settle ON invex.product_batches;
DROP FUNCTION IF EXISTS invex.trg_restock_settle();

-- What is still to come. The device has the same rule (frontend/src/lib/offline/stock.ts).
CREATE OR REPLACE VIEW invex.open_restock_orders AS
SELECT id, product_id, location_id, quantity, received, expected_date, ordered_by, ordered_at
  FROM invex.restock_orders
 WHERE status = 'open' AND expected_date > (now() AT TIME ZONE 'Asia/Manila')::date - 14;

-- As in 023, from the two views above.
CREATE OR REPLACE FUNCTION invex.fn_restock(
    p_location_id INTEGER DEFAULT NULL,
    p_today       DATE    DEFAULT (now() AT TIME ZONE 'Asia/Manila')::date
)
RETURNS TABLE (
    product_id    INTEGER,
    location_id   INTEGER,
    low_level     INTEGER,
    fill_level    INTEGER,
    on_hand       INTEGER,
    expired       INTEGER,
    usable        INTEGER,
    on_order      INTEGER,
    amount        INTEGER,
    state         TEXT,
    order_id      INTEGER,
    expected_date DATE,
    ordered_by    INTEGER,
    ordered_at    TIMESTAMPTZ
)
LANGUAGE sql STABLE AS $$
    SELECT ps.product_id, ps.location_id, ps.low_level, ps.fill_level, ps.on_hand, ps.expired, ps.usable,
           LEAST(coming.quantity, 2147483647)::INTEGER,
           GREATEST(ps.fill_level - ps.usable - coming.quantity, 0)::INTEGER,
           CASE WHEN o.id IS NULL THEN 'to_order' WHEN o.expected_date >= p_today THEN 'ordered' ELSE 'late' END,
           o.id, o.expected_date, o.ordered_by, o.ordered_at
      FROM invex.vw_usable_stock ps
      JOIN invex.active_products p ON p.id = ps.product_id
      JOIN invex.active_locations l ON l.id = ps.location_id
     CROSS JOIN LATERAL (
           SELECT COALESCE(SUM(r.quantity - r.received), 0) AS quantity FROM invex.open_restock_orders r
            WHERE r.product_id = ps.product_id AND r.location_id = ps.location_id) coming
      LEFT JOIN LATERAL (
           SELECT r.id, r.expected_date, r.ordered_by, r.ordered_at FROM invex.open_restock_orders r
            WHERE r.product_id = ps.product_id AND r.location_id = ps.location_id
            ORDER BY r.expected_date DESC, r.id DESC LIMIT 1) o ON TRUE
     WHERE ps.fill_level > 0
       AND ps.usable <= ps.low_level
       AND (p_location_id IS NULL OR ps.location_id = p_location_id);
$$;

-- ---------------------------------------------------------------- deleting a product

-- SQLSTATE 55006 (object in use): the app answers 409.
CREATE OR REPLACE PROCEDURE invex.sp_soft_delete_product(
    p_product_id INTEGER,
    p_user_id    INTEGER
)
LANGUAGE plpgsql AS $$
DECLARE
    v_pieces  TEXT;
    v_orders  TEXT;
    v_reviews TEXT;
BEGIN
    PERFORM set_config('app.user_id', p_user_id::TEXT, true);

    -- The stock rows first, as every movement does, so the two never wait on each other.
    PERFORM 1 FROM invex.product_stock WHERE product_id = p_product_id ORDER BY location_id FOR UPDATE;
    PERFORM 1 FROM invex.products WHERE id = p_product_id AND is_deleted = FALSE FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Product not found.' USING ERRCODE = 'P0002';
    END IF;

    SELECT ' ' || string_agg(format('%s %s at %s', ps.quantity, CASE ps.quantity WHEN 1 THEN 'piece' ELSE 'pieces' END, l.name), ', ' ORDER BY l.name)
           || ': take them out first.'
      INTO v_pieces
      FROM invex.product_stock ps JOIN invex.active_locations l ON l.id = ps.location_id
     WHERE ps.product_id = p_product_id AND ps.quantity > 0;

    SELECT ' ' || string_agg(format('%s on the way to %s', o.coming, o.name), ', ' ORDER BY o.name) || ': close the order on the Restock page.'
      INTO v_orders
      FROM (SELECT l.name, SUM(r.quantity - r.received) AS coming
              FROM invex.open_restock_orders r JOIN invex.active_locations l ON l.id = r.location_id
             WHERE r.product_id = p_product_id GROUP BY l.id, l.name) o;

    -- A record that is kept whole ('held') has its products inside details.
    SELECT ' ' || string_agg(format('%s to review%s', r.n, ' at ' || r.name), ', ' ORDER BY r.name) || ': decide them first.'
      INTO v_reviews
      FROM (SELECT l.name, COUNT(*) AS n
              FROM invex.stock_reviews s LEFT JOIN invex.locations l ON l.id = s.location_id
             WHERE s.status = 'waiting'
               AND (s.product_id = p_product_id
                    OR s.details @> jsonb_build_object('items', jsonb_build_array(jsonb_build_object('product_id', p_product_id))))
             GROUP BY l.id, l.name) r;

    IF v_pieces IS NOT NULL OR v_orders IS NOT NULL OR v_reviews IS NOT NULL THEN
        RAISE EXCEPTION '%', concat('This product cannot be deleted yet.', v_pieces, v_orders, v_reviews) USING ERRCODE = '55006';
    END IF;

    UPDATE invex.products SET is_deleted = TRUE WHERE id = p_product_id;
END;
$$;

-- ---------------------------------------------------------------- stock and lots that disagree (014)

DROP VIEW IF EXISTS invex.vw_batch_drift; -- the type of a column cannot be replaced
CREATE VIEW invex.vw_batch_drift AS
SELECT p.id AS product_id, p.name AS product, l.id AS location_id, l.name AS location, ps.quantity AS stock,
       COALESCE(b.total, 0) AS batch_total
  FROM invex.product_stock ps
  JOIN invex.products p  ON p.id = ps.product_id
  JOIN invex.locations l ON l.id = ps.location_id
  LEFT JOIN (SELECT product_id, location_id, SUM(quantity) AS total
               FROM invex.product_batches
              WHERE is_deleted = FALSE
              GROUP BY product_id, location_id) b
         ON b.product_id = ps.product_id AND b.location_id = ps.location_id
 WHERE p.track_expiry = TRUE
   AND p.is_deleted = FALSE
   AND ps.quantity <> COALESCE(b.total, 0);

-- ---------------------------------------------------------------- who may use them

REVOKE ALL ON invex.vw_usable_stock, invex.open_restock_orders, invex.vw_batch_drift FROM PUBLIC;

-- Supabase's API roles too, by name (as 010 does), in case default privileges on invex ever grant them.
DO $$
DECLARE
  api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    EXECUTE format('REVOKE ALL ON invex.vw_usable_stock, invex.open_restock_orders, invex.vw_batch_drift, invex.ask_v_orders FROM %I', api_role);
  END LOOP;
END $$;

COMMIT;
