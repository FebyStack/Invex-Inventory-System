-- 024: fixes found by the what-if hunt and the security check of parts 1 to 6. In this order: stock that can be used, orders in
-- parts and deleting a product; another date is another lot; barcodes on several products; a deleted site stays empty; late
-- records, PINs and hand-overs; who may run the functions (last, because PostgreSQL lets everybody run a new one).
-- One transaction, giving up after 5s of waiting for a lock (see 005). Idempotent. Run it right before deploying the code that uses
-- it. The older code works with it; the first pieces of a tracked product it makes in between go to the lot without a date.
-- Tests: database/tests/migration024*.test.js, sites.test.js and heldItems.test.js (pnpm test).

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ========================================================================
-- stock that can be used, orders that arrive in parts, and which products may be deleted.
--   1. vw_usable_stock says how much of a product can be used at a site: everything but the lots past their date. The restock
--      list, the forecast, the dashboard and Ask all read it.
--   2. restock_orders stay open until all of it has come or an admin closes them. open_restock_orders leaves out the ones whose
--      expected date was 14 days ago. Being above the low level closes nothing any more (trg_restock_settle goes).
--   3. sp_soft_delete_product refuses while a site has pieces, an order is open or something waits to be reviewed.
--   4. Totals of orders in Ask's views, and of lots in vw_batch_drift, are BIGINT: many records together do not fit an INTEGER.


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

-- ========================================================================
-- another date is another lot.
--   1. product_batches.expiry_date may be empty: a lot whose date nobody has entered yet ("No date").
--   2. fn_lot_for: the one rule for which lot pieces of a name and a date belong to. A transfer uses it, so a lot never
--      changes its date on the way, and expired pieces stay where they are.
--   3. Pieces of a product that tracks lots are always in one: what is in none goes to the lot without a date
--      (fn_undated_lots), when tracking is switched on and once here for what is there already.
--   4. "Today" is the date in Manila in every list of what expires.


-- A lot without a date, and the day it came in as a date in Manila.
ALTER TABLE invex.product_batches
    ALTER COLUMN expiry_date DROP NOT NULL,
    ALTER COLUMN received_date SET DEFAULT (now() AT TIME ZONE 'Asia/Manila')::date;

-- ---------------------------------------------------------------- which lot

-- A lot keeps its date when its pieces are gone: one that is empty (or deleted) makes room for another date of the same name,
-- hidden and called "<name> (<date>)". When a record is undone, its pieces are in that lot again, with the date they have.
CREATE OR REPLACE FUNCTION invex.fn_lot_make_room(
    p_product_id  INTEGER,
    p_location_id INTEGER,
    p_batch_no    TEXT,
    p_expiry_date DATE
)
RETURNS VOID
LANGUAGE plpgsql AS $$
DECLARE
    r      RECORD;
    v_date TEXT;
    v_name TEXT;
BEGIN
    FOR r IN SELECT b.id, b.batch_no, b.expiry_date FROM invex.product_batches b
              WHERE b.product_id = p_product_id AND b.location_id = p_location_id AND (b.quantity = 0 OR b.is_deleted)
                AND lower(b.batch_no) = lower(p_batch_no) AND b.expiry_date IS DISTINCT FROM p_expiry_date
              ORDER BY b.id
    LOOP
        v_date := ' (' || COALESCE(to_char(r.expiry_date, 'YYYY-MM-DD'), 'no date') || ')';
        v_name := left(r.batch_no, 50 - length(v_date)) || v_date;
        IF EXISTS (SELECT 1 FROM invex.product_batches b WHERE b.product_id = p_product_id AND b.location_id = p_location_id AND lower(b.batch_no) = lower(v_name)) THEN
            v_name := left(r.batch_no, 38) || ' #' || r.id;
        END IF;
        UPDATE invex.product_batches SET batch_no = v_name, quantity = 0, is_deleted = TRUE, deleted_at = COALESCE(deleted_at, now()) WHERE id = r.id;
    END LOOP;
END;
$$;

-- The lot of this name and date at a site: the one that is there, else a new one. When that name holds pieces with another date it is "<name> (<date>)", as in stock in
-- (backend/services/records/stock.js). The caller holds the lock on the stock row.
CREATE OR REPLACE FUNCTION invex.fn_lot_for(
    p_product_id  INTEGER,
    p_location_id INTEGER,
    p_batch_no    TEXT,
    p_expiry_date DATE
)
RETURNS INTEGER
LANGUAGE plpgsql AS $$
DECLARE
    v_date TEXT := ' (' || COALESCE(to_char(p_expiry_date, 'YYYY-MM-DD'), 'no date') || ')';
    v_name TEXT := CASE WHEN right(p_batch_no, length(v_date)) = v_date THEN left(p_batch_no, -length(v_date)) ELSE p_batch_no END;
    v_long TEXT := left(v_name, 50 - length(v_date)) || v_date;
    v_id   INTEGER;
BEGIN
    SELECT b.id INTO v_id
      FROM invex.product_batches b
     WHERE b.product_id = p_product_id AND b.location_id = p_location_id AND NOT b.is_deleted
       AND lower(b.batch_no) IN (lower(v_name), lower(v_long)) AND b.expiry_date IS NOT DISTINCT FROM p_expiry_date
     ORDER BY (b.batch_no = v_name) DESC, (lower(b.batch_no) = lower(v_name)) DESC, b.id
     LIMIT 1;
    IF FOUND THEN
        RETURN v_id;
    END IF;

    FOREACH v_name IN ARRAY ARRAY[v_name, v_long] LOOP
        CONTINUE WHEN EXISTS (
            SELECT 1 FROM invex.product_batches b
             WHERE b.product_id = p_product_id AND b.location_id = p_location_id AND NOT b.is_deleted
               AND lower(b.batch_no) = lower(v_name) AND b.quantity > 0);
        PERFORM invex.fn_lot_make_room(p_product_id, p_location_id, v_name, p_expiry_date);
        INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
        VALUES (p_product_id, p_location_id, v_name, 0, p_expiry_date)
        ON CONFLICT (product_id, location_id, batch_no)
        DO UPDATE SET quantity = 0, is_deleted = FALSE, deleted_at = NULL
        WHERE invex.product_batches.is_deleted
        RETURNING id INTO v_id;
        IF FOUND THEN
            RETURN v_id;
        END IF;
    END LOOP;
    RAISE EXCEPTION 'Lot % is there with other dates. Change its date on the Batches page first.', p_batch_no;
END;
$$;

-- As in 015, but pieces no batch is named for go to the lot without a date instead of to a lot with somebody else's date.
CREATE OR REPLACE FUNCTION invex.fn_batches_add(
    p_product_id  INTEGER,
    p_location_id INTEGER,
    p_qty         INTEGER,
    p_batch_no    TEXT,
    p_tracked     BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql AS $$
DECLARE
    v_id INTEGER;
BEGIN
    UPDATE invex.product_batches SET quantity = quantity + p_qty
     WHERE product_id = p_product_id AND location_id = p_location_id AND batch_no = p_batch_no AND is_deleted = FALSE;
    IF FOUND OR NOT p_tracked THEN
        RETURN;
    END IF;
    v_id := invex.fn_lot_for(p_product_id, p_location_id, 'No date', NULL);
    UPDATE invex.product_batches SET quantity = quantity + p_qty WHERE id = v_id;
END;
$$;

-- As in 015, but with a destination each piece keeps its date there (fn_lot_for), and what has expired is not taken.
-- The one of 025 goes first, when this file runs again after it: two that fit the same call are an error. 025 then has to run again too.
DROP FUNCTION IF EXISTS invex.fn_batches_take(INTEGER, INTEGER, INTEGER, TEXT, BOOLEAN);
CREATE OR REPLACE FUNCTION invex.fn_batches_take(
    p_product_id     INTEGER,
    p_location_id    INTEGER,
    p_qty            INTEGER,
    p_batch_no       TEXT,
    p_tracked        BOOLEAN,
    p_to_location_id INTEGER DEFAULT NULL
)
RETURNS INTEGER
LANGUAGE plpgsql AS $$
DECLARE
    v_batch RECORD;
    v_left  INTEGER := p_qty;
    v_take  INTEGER;
    v_to    INTEGER;
    v_moved INTEGER := 0;
BEGIN
    FOR v_batch IN
        SELECT b.id, b.batch_no, b.expiry_date, b.quantity
          FROM invex.product_batches b
         WHERE b.product_id = p_product_id AND b.location_id = p_location_id AND b.is_deleted = FALSE
           AND b.quantity > 0
           AND (p_tracked OR b.batch_no = p_batch_no)
           AND NOT (p_tracked AND p_to_location_id IS NOT NULL
                    AND COALESCE(b.expiry_date < (now() AT TIME ZONE 'Asia/Manila')::date, FALSE))
         ORDER BY COALESCE(b.batch_no = p_batch_no, FALSE) DESC, b.expiry_date, b.id
           FOR UPDATE
    LOOP
        EXIT WHEN v_left = 0;
        v_take := LEAST(v_left, v_batch.quantity);
        UPDATE invex.product_batches SET quantity = quantity - v_take WHERE id = v_batch.id;
        v_left := v_left - v_take;

        IF p_to_location_id IS NOT NULL THEN
            v_to := invex.fn_lot_for(p_product_id, p_to_location_id, v_batch.batch_no, v_batch.expiry_date);
            UPDATE invex.product_batches SET quantity = quantity + v_take WHERE id = v_to;
            v_moved := v_moved + v_take;
        END IF;
    END LOOP;
    RETURN v_moved;
END;
$$;

-- As in 015, and refuses what has expired. The caller has taken p_qty off the stock of the first site already.
CREATE OR REPLACE FUNCTION invex.fn_move_batches(
    p_product_id       INTEGER,
    p_from_location_id INTEGER,
    p_to_location_id   INTEGER,
    p_qty              INTEGER,
    p_batch_id         INTEGER DEFAULT NULL,
    p_reverse          BOOLEAN DEFAULT FALSE
)
RETURNS VOID
LANGUAGE plpgsql AS $$
DECLARE
    v_today    DATE := (now() AT TIME ZONE 'Asia/Manila')::date;
    v_batch_no TEXT;
    v_expiry   DATE;
    v_tracked  BOOLEAN;
    v_source   INTEGER := CASE WHEN p_reverse THEN p_to_location_id ELSE p_from_location_id END;
    v_dest     INTEGER := CASE WHEN p_reverse THEN p_from_location_id ELSE p_to_location_id END;
    v_expired  INTEGER;
    v_good     INTEGER;
    v_moved    INTEGER;
BEGIN
    IF p_qty IS NULL OR p_qty <= 0 THEN
        RETURN;
    END IF;
    SELECT b.batch_no, b.expiry_date INTO v_batch_no, v_expiry
      FROM invex.product_batches b
     WHERE b.id = p_batch_id AND b.product_id = p_product_id AND b.location_id = p_from_location_id;
    SELECT p.track_expiry INTO v_tracked FROM invex.products p WHERE p.id = p_product_id;
    v_tracked := COALESCE(v_tracked, FALSE);
    IF NOT v_tracked AND v_batch_no IS NULL THEN
        RETURN;
    END IF;

    IF v_tracked AND v_expiry < v_today THEN
        RAISE EXCEPTION 'Lot % expired on %. It cannot go to another site. Record it with Stock out, reason Expired.',
            v_batch_no, to_char(v_expiry, 'FMDD Mon YYYY');
    END IF;
    IF v_tracked THEN
        SELECT COALESCE(SUM(b.quantity), 0) INTO v_expired
          FROM invex.product_batches b
         WHERE b.product_id = p_product_id AND b.location_id = v_source AND NOT b.is_deleted AND b.expiry_date < v_today;
        SELECT GREATEST(0, ps.quantity + p_qty - v_expired) INTO v_good
          FROM invex.product_stock ps WHERE ps.product_id = p_product_id AND ps.location_id = v_source;
        IF v_good < p_qty THEN
            RAISE EXCEPTION '% can go to another site: % expired. Record what has expired with Stock out, reason Expired.',
                CASE v_good WHEN 0 THEN 'None of these' ELSE 'Only ' || v_good || ' of these' END,
                CASE WHEN v_good = 0 THEN 'they have' ELSE 'the others have' END;
        END IF;
    END IF;

    v_moved := invex.fn_batches_take(p_product_id, v_source, p_qty, v_batch_no, v_tracked, v_dest);
    IF v_tracked AND p_qty > v_moved THEN
        PERFORM invex.fn_batches_add(p_product_id, v_dest, p_qty - v_moved, NULL, v_tracked);
    END IF;
END;
$$;

-- ---------------------------------------------------------------- pieces in no lot

-- Puts the pieces of tracked products that are in no lot into the lot without a date of their site, with the boxes they are
-- in and the write-offs that wait for them. One product, or all of them. For one product also the other way: where its lots
-- hold more than the stock, because that went down while it kept no lots, the rest comes off what expires first.
CREATE OR REPLACE FUNCTION invex.fn_undated_lots(p_product_id INTEGER DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql AS $$
DECLARE
    r     RECORD;
    v_lot INTEGER;
BEGIN
    PERFORM 1 FROM invex.product_stock ps
      WHERE p_product_id IS NULL OR ps.product_id = p_product_id ORDER BY ps.product_id, ps.location_id FOR UPDATE;
    PERFORM invex.fn_batches_take(d.product_id, d.location_id, (d.batch_total - d.stock)::INTEGER, NULL, TRUE)
       FROM invex.vw_batch_drift d
      WHERE d.batch_total > d.stock AND d.product_id = p_product_id;
    FOR r IN
        SELECT d.product_id, d.location_id, d.stock - d.batch_total AS loose
          FROM invex.vw_batch_drift d
         WHERE d.stock > d.batch_total AND (p_product_id IS NULL OR d.product_id = p_product_id)
         ORDER BY d.product_id, d.location_id
    LOOP
        v_lot := invex.fn_lot_for(r.product_id, r.location_id, 'No date', NULL);
        UPDATE invex.product_batches SET quantity = quantity + r.loose WHERE id = v_lot;
        UPDATE invex.box_labels SET batch_id = v_lot
         WHERE product_id = r.product_id AND location_id = r.location_id AND status = 'in_stock' AND batch_id IS NULL;
        UPDATE invex.stock_reviews SET batch_id = v_lot
         WHERE product_id = r.product_id AND location_id = r.location_id AND kind = 'write_off' AND status = 'waiting' AND batch_id IS NULL;
    END LOOP;
END;
$$;

-- Once for what is there already.
SELECT invex.fn_undated_lots();

-- ---------------------------------------------------------------- today is the date in Manila

-- 021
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
           (now() AT TIME ZONE 'Asia/Manila')::date,
           (pb.expiry_date - (now() AT TIME ZONE 'Asia/Manila')::date)::INTEGER
      FROM invex.product_batches pb
      JOIN invex.products p ON p.id = pb.product_id
      JOIN invex.locations l ON l.id = pb.location_id
     WHERE pb.is_deleted = FALSE
       AND p.is_deleted = FALSE
       AND (p_location_id IS NULL OR pb.location_id = p_location_id)
       AND pb.expiry_date <= (now() AT TIME ZONE 'Asia/Manila')::date + p_days
     ORDER BY pb.expiry_date ASC;
$$;

-- 009
CREATE OR REPLACE VIEW invex.vw_expiring_batches AS
SELECT
    pb.batch_no,
    p.sku,
    p.name AS product_name,
    l.id AS location_id,
    l.name AS location_name,
    pb.quantity,
    pb.expiry_date,
    (now() AT TIME ZONE 'Asia/Manila')::date AS today,
    (pb.expiry_date - (now() AT TIME ZONE 'Asia/Manila')::date) AS days_until_expiry
FROM invex.product_batches pb
JOIN invex.products p ON pb.product_id = p.id
JOIN invex.locations l ON pb.location_id = l.id
WHERE pb.is_deleted = FALSE
  AND p.is_deleted = FALSE
  AND pb.quantity > 0
  AND pb.expiry_date <= (now() AT TIME ZONE 'Asia/Manila')::date + 30;

-- database.sql
CREATE OR REPLACE VIEW invex.location_stock_summary AS
SELECT
    l.id                                        AS location_id,
    l.name                                      AS location_name,
    l.code                                      AS location_code,
    l.type                                      AS location_type,
    l.color                                     AS location_color,
    COUNT(DISTINCT ps.product_id)               AS total_products,
    COALESCE(SUM(ps.quantity), 0)               AS total_units,
    COUNT(DISTINCT CASE
        WHEN ps.quantity = 0
        THEN ps.product_id
    END)                                        AS out_of_stock_count,
    COUNT(DISTINCT CASE
        WHEN pb.expiry_date <= (now() AT TIME ZONE 'Asia/Manila')::date + 30
         AND pb.expiry_date >= (now() AT TIME ZONE 'Asia/Manila')::date
         AND pb.is_deleted = FALSE
        THEN pb.id
    END)                                        AS expiring_soon_count,
    COUNT(DISTINCT CASE
        WHEN pb.expiry_date < (now() AT TIME ZONE 'Asia/Manila')::date
         AND pb.is_deleted = FALSE
        THEN pb.id
    END)                                        AS expired_count
FROM invex.locations l
LEFT JOIN invex.product_stock ps
    ON ps.location_id = l.id
LEFT JOIN invex.product_batches pb
    ON pb.location_id = l.id
   AND pb.product_id  = ps.product_id
WHERE l.is_deleted = FALSE
GROUP BY l.id, l.name, l.code, l.type, l.color;

-- ---------------------------------------------------------------- who may use them

-- They change stock: only the app's login, their owner, calls them (see 015).
REVOKE EXECUTE ON FUNCTION invex.fn_lot_for(INTEGER, INTEGER, TEXT, DATE), invex.fn_undated_lots(INTEGER) FROM PUBLIC;

-- Supabase's API roles too, by name (as 010 does), in case default privileges on invex ever grant them.
DO $$
DECLARE
  api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION invex.fn_lot_for(integer, integer, text, date), invex.fn_undated_lots(integer) FROM %I', api_role);
  END LOOP;
END $$;

-- ========================================================================
-- a barcode may be on several products, and two more kinds of review.
--   1. product_barcodes: makers use one code for two strengths. An admin says so when saving the second product, and who scans it
--      chooses which one it is. Each product has its own row, with its own amount inside.
--   2. stock_reviews: `other_product` (the scanned barcode is on another product now) and `pack_size` (staff said how many are
--      inside a barcode).


-- One row per product and code, instead of one per code.
ALTER TABLE invex.product_barcodes
    DROP CONSTRAINT IF EXISTS product_barcodes_code_key,
    DROP CONSTRAINT IF EXISTS product_barcodes_code_product_key,
    ADD CONSTRAINT product_barcodes_code_product_key UNIQUE (code, product_id);

-- The kinds of review, with the two new ones.
ALTER TABLE invex.stock_reviews
    DROP CONSTRAINT IF EXISTS stock_reviews_kind_check,
    ADD CONSTRAINT stock_reviews_kind_check
        CHECK (kind IN ('short', 'expired_lot', 'lot_changed', 'clock', 'write_off', 'held', 'person', 'no_barcode', 'label_used',
                        'other_product', 'pack_size'));

-- ========================================================================
-- a deleted site stays empty.
--   trg_site_open: whatever brings pieces, a person, a shared device or an open order to a site holds that site until its
--   transaction ends, and is refused (SITE1) when the site was deleted. Deleting a site holds the same row, so of two at the
--   same moment one waits for the other, whichever code they come from. Taking pieces out is never refused. Records that wait
--   for an admin are not refused either, so none is lost; their foreign key holds the site.
-- The older code works with it too. Run it before deploying the code that uses it.


CREATE OR REPLACE FUNCTION invex.trg_site_open()
RETURNS TRIGGER AS $$
DECLARE
    v_deleted BOOLEAN;
BEGIN
    -- FOR SHARE waits for a deletion that is not finished, and makes a later one wait for this.
    SELECT is_deleted INTO v_deleted FROM invex.locations WHERE id = NEW.location_id FOR SHARE;
    IF v_deleted THEN
        RAISE EXCEPTION 'location % is deleted', NEW.location_id USING ERRCODE = 'SITE1';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
REVOKE EXECUTE ON FUNCTION invex.trg_site_open() FROM PUBLIC;

-- Pieces: stock in, a transfer, an adjustment, an import, an undo.
DROP TRIGGER IF EXISTS trg_site_open_insert ON invex.product_stock;
CREATE TRIGGER trg_site_open_insert BEFORE INSERT ON invex.product_stock
    FOR EACH ROW WHEN (NEW.quantity > 0) EXECUTE FUNCTION invex.trg_site_open();
DROP TRIGGER IF EXISTS trg_site_open_update ON invex.product_stock;
CREATE TRIGGER trg_site_open_update BEFORE UPDATE OF quantity ON invex.product_stock
    FOR EACH ROW WHEN (NEW.quantity > OLD.quantity) EXECUTE FUNCTION invex.trg_site_open();

-- People: a new account, a move to another site, an account that is enabled again.
DROP TRIGGER IF EXISTS trg_site_open_insert ON invex.users;
CREATE TRIGGER trg_site_open_insert BEFORE INSERT ON invex.users
    FOR EACH ROW WHEN (NEW.location_id IS NOT NULL) EXECUTE FUNCTION invex.trg_site_open();
DROP TRIGGER IF EXISTS trg_site_open_update ON invex.users;
CREATE TRIGGER trg_site_open_update BEFORE UPDATE OF location_id, disabled_at, is_deleted ON invex.users
    FOR EACH ROW WHEN (NEW.location_id IS NOT NULL AND (NEW.location_id IS DISTINCT FROM OLD.location_id
        OR (NEW.disabled_at IS NULL AND OLD.disabled_at IS NOT NULL) OR (OLD.is_deleted AND NOT NEW.is_deleted)))
    EXECUTE FUNCTION invex.trg_site_open();

-- Shared devices never move; one that was removed is not used again.
DROP TRIGGER IF EXISTS trg_site_open_insert ON invex.devices;
CREATE TRIGGER trg_site_open_insert BEFORE INSERT ON invex.devices
    FOR EACH ROW EXECUTE FUNCTION invex.trg_site_open();

-- Open orders: a new one, or one that is opened again when the stock in is undone.
DROP TRIGGER IF EXISTS trg_site_open_insert ON invex.restock_orders;
CREATE TRIGGER trg_site_open_insert BEFORE INSERT ON invex.restock_orders
    FOR EACH ROW WHEN (NEW.status = 'open') EXECUTE FUNCTION invex.trg_site_open();
DROP TRIGGER IF EXISTS trg_site_open_update ON invex.restock_orders;
CREATE TRIGGER trg_site_open_update BEFORE UPDATE OF status ON invex.restock_orders
    FOR EACH ROW WHEN (NEW.status = 'open' AND OLD.status <> 'open') EXECUTE FUNCTION invex.trg_site_open();

-- ========================================================================
-- records that come late, PINs and hand-overs.


-- A record made offline may name a product that was deleted since: its lines are kept, so the books show what was really moved.
-- The app decides when (syncService: only an admin). Every other new line for a deleted product is still refused.
CREATE OR REPLACE FUNCTION invex.trg_order_items_check_refs()
RETURNS TRIGGER AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM invex.orders WHERE id = NEW.order_id AND saved_offline) THEN
        PERFORM invex.prevent_soft_deleted_reference('invex.products', NEW.product_id);
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Since when a shared device sends PINs that were given for the contents too. Empty: it may still run the app from before.
ALTER TABLE invex.devices ADD COLUMN IF NOT EXISTS pin_contents_since TIMESTAMPTZ;

-- How many records were handed over with the cookie of this session after it ended: there is a limit (sessionModel).
ALTER TABLE invex.sessions ADD COLUMN IF NOT EXISTS handed_over INTEGER NOT NULL DEFAULT 0;

-- When the PIN was last set or removed: it says nothing about a record made before that. Empty: not since this migration.
ALTER TABLE invex.users ADD COLUMN IF NOT EXISTS pin_changed_at TIMESTAMPTZ;

-- Wrong PINs are counted for each person over 24 hours, and many of them are an alert for the admins.
CREATE INDEX IF NOT EXISTS idx_activity_logs_wrong_pins ON invex.activity_logs (entity_id, created_at) WHERE action = 'PIN_WRONG';
ALTER TABLE invex.notifications
    DROP CONSTRAINT IF EXISTS notifications_type_check,
    ADD CONSTRAINT notifications_type_check
        CHECK (type IN ('LOW_STOCK', 'OUT_OF_STOCK', 'EXPIRING_BATCH', 'EXPIRED_BATCH', 'RESTOCK', 'WRONG_PINS'));

-- The list of records looks up the reviews of each order: who was picked, who handed it over.
CREATE INDEX IF NOT EXISTS idx_stock_reviews_order ON invex.stock_reviews (order_id) WHERE order_id IS NOT NULL;
-- And the items of it that were not saved with it.
CREATE INDEX IF NOT EXISTS idx_stock_reviews_rest_of ON invex.stock_reviews ((details ->> 'rest_of')) WHERE details ->> 'rest_of' IS NOT NULL;

-- The lots of a product at a site. With the site alone (004b) an import read every lot of the site for each of its rows.
-- The name of a deleted category is free again.
CREATE UNIQUE INDEX IF NOT EXISTS uq_categories_name ON invex.categories (name) WHERE is_deleted = FALSE;
ALTER TABLE invex.categories DROP CONSTRAINT IF EXISTS categories_name_key;
CREATE INDEX IF NOT EXISTS idx_batches_site_product ON invex.product_batches (location_id, product_id) WHERE is_deleted = FALSE;
DROP INDEX IF EXISTS invex.idx_invex_batches_location;

-- ========================================================================
-- only the app's own login may run the functions and procedures of the schema. Must come after every CREATE
-- FUNCTION / PROCEDURE of 024: PostgreSQL lets everybody run a new one until this is taken away.


REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA invex FROM PUBLIC;
-- Supabase's API roles too, by name (as 010 does), in case default privileges on invex ever grant them.
DO $$
DECLARE
  api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA invex FROM %I', api_role);
  END LOOP;
END $$;
-- The ask_v_ views use this one, and a view runs its functions as whoever reads it.
GRANT EXECUTE ON FUNCTION invex.fn_product_label(VARCHAR, VARCHAR) TO invex_ask_reader;

-- Run again on a database that has later parts, this file puts older versions back: say which files have to follow.
DO $$
DECLARE
  later text;
BEGIN
  SELECT string_agg(file, ', ' ORDER BY file) INTO later
    FROM (VALUES ('025_transfers.sql', 'invex.transfers'), ('026_counts.sql', 'invex.counts'), ('027_system_health.sql', 'invex.backup_runs'), ('028_count_between.sql', 'invex.idx_stock_reviews_write_offs')) AS f(file, makes) WHERE to_regclass(makes) IS NOT NULL;
  IF later IS NOT NULL THEN
    RAISE NOTICE 'Older versions are back. Run these again now, in this order: %', later;
  END IF;
END $$;

COMMIT;
