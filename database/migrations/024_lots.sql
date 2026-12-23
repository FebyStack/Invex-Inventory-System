-- 024: another date is another lot.
--   1. product_batches.expiry_date may be empty: a lot whose date nobody has entered yet ("No date").
--   2. fn_lot_for: the one rule for which lot pieces of a name and a date belong to. A transfer uses it, so a lot never
--      changes its date on the way, and expired pieces stay where they are.
--   3. Pieces of a product that tracks lots are always in one: what is in none goes to the lot without a date
--      (fn_undated_lots), when tracking is switched on and once here for what is there already.
--   4. "Today" is the date in Manila in every list of what expires.
-- One transaction, giving up after 5s of waiting for a lock (see 005). Idempotent.
-- Run it right before deploying the code that uses it. The older code works with it; the first pieces of a product it makes
-- in between go to the lot without a date.
-- Tests: database/tests/migration024Lots.test.js, batchSync.test.js, functions.test.js (pnpm test).

BEGIN;
SET LOCAL lock_timeout = '5s';

-- A lot without a date, and the day it came in as a date in Manila.
ALTER TABLE invex.product_batches
    ALTER COLUMN expiry_date DROP NOT NULL,
    ALTER COLUMN received_date SET DEFAULT (now() AT TIME ZONE 'Asia/Manila')::date;

-- ---------------------------------------------------------------- which lot

-- The lot of this name and date at a site: the one that is there, else an empty one of that name, which takes the date,
-- else a new one. When that name holds pieces with another date it is "<name> (<date>)", as in stock in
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
        SELECT b.id INTO v_id
          FROM invex.product_batches b
         WHERE b.product_id = p_product_id AND b.location_id = p_location_id AND NOT b.is_deleted
           AND lower(b.batch_no) = lower(v_name)
         ORDER BY b.quantity > 0, (b.batch_no = v_name) DESC, b.id
         LIMIT 1;
        IF FOUND THEN
            UPDATE invex.product_batches SET expiry_date = p_expiry_date WHERE id = v_id AND quantity = 0;
        ELSE
            INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
            VALUES (p_product_id, p_location_id, v_name, 0, p_expiry_date)
            ON CONFLICT (product_id, location_id, batch_no)
            DO UPDATE SET quantity = 0, expiry_date = EXCLUDED.expiry_date, is_deleted = FALSE, deleted_at = NULL
            WHERE invex.product_batches.is_deleted
            RETURNING id INTO v_id;
        END IF;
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
-- in and the write-offs that wait for them. One product, or all of them.
CREATE OR REPLACE FUNCTION invex.fn_undated_lots(p_product_id INTEGER DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql AS $$
DECLARE
    r     RECORD;
    v_lot INTEGER;
BEGIN
    PERFORM 1 FROM invex.product_stock ps
      WHERE p_product_id IS NULL OR ps.product_id = p_product_id ORDER BY ps.product_id, ps.location_id FOR UPDATE;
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

COMMIT;
