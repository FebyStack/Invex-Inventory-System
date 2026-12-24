-- 026: counting the stock.
--   1. counts: one row per product somebody counted. `stock` is what Invex had at the moment of the count and `reported` how many
--      of those waited to be written off: they may be gone or still there, so a count between the two is right. What was
--      expected and the difference follow from that. A correction is a stock_adjustments row (reason COUNT) or, for pieces
--      that were used, an order; `boxes` is what it took off the labels of boxes. One count per product and site can wait.
--   2. count_tasks: what each site counts on a day (Manila), chosen once; locations.daily_counts says how many.
--      open_counts are today's that nobody has counted yet: people who count may not see how many there should be. open_shorts
--      are the records that would tell them.
--   3. stock_reviews: the kinds count_difference and count_changed.
--   4. stock_adjustments.user_id may be empty, as in orders: a shared device did not know who counted.
--   5. ask_v_stock and ask_v_batches give no number of a product in open_counts to people who may count it; ask_v_orders,
--      ask_v_order_lines and ask_v_adjustments none of a record in open_shorts.
--   6. fn_lot_for speaks of the Lots page.
-- One transaction, giving up after 5s of waiting for a lock (see 005). Idempotent.
-- Run it before deploying the code that uses it; the older code works with it.
-- Tests: database/tests/migration026.test.js, counts.test.js, countLate.test.js, countBlind.test.js, countRandom.test.js (pnpm test).

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------- counts

CREATE TABLE IF NOT EXISTS invex.counts (
    id            SERIAL      PRIMARY KEY,
    location_id   INTEGER     NOT NULL REFERENCES invex.locations(id),
    product_id    INTEGER     NOT NULL REFERENCES invex.products(id),
    made_at       TIMESTAMPTZ NOT NULL,
    counted       INTEGER     NOT NULL CHECK (counted >= 0),
    stock         INTEGER     NOT NULL, -- below 0: more was recorded as taken before the count than Invex knew of
    reported      INTEGER     NOT NULL DEFAULT 0 CHECK (reported >= 0),
    returned      INTEGER     NOT NULL DEFAULT 0 CHECK (returned >= 0), -- of `reported`: not written off after all, and not compared with that yet
    expected      INTEGER     GENERATED ALWAYS AS (GREATEST(stock - reported, LEAST(counted, stock))) STORED,
    difference    INTEGER     GENERATED ALWAYS AS (counted - GREATEST(stock - reported, LEAST(counted, stock))) STORED,
    as_used       BOOLEAN     NOT NULL DEFAULT FALSE,
    status        VARCHAR(20) NOT NULL CHECK (status IN ('matched', 'corrected', 'waiting', 'approved', 'refused', 'undone')),
    order_id      INTEGER     REFERENCES invex.orders(id),
    adjustment_id INTEGER     REFERENCES invex.stock_adjustments(id),
    boxes         JSONB       NOT NULL DEFAULT '[]', -- [{ id, quantity }]
    review_id     INTEGER     REFERENCES invex.stock_reviews(id),
    submission_id VARCHAR(64), -- the record it was in (submissions.key)
    counted_by    INTEGER     REFERENCES invex.users(id), -- empty: a shared device did not know who
    device_id     INTEGER     REFERENCES invex.devices(id),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT counts_owner_check CHECK (num_nonnulls(counted_by, device_id) > 0),
    CONSTRAINT counts_correction_check CHECK (num_nonnulls(order_id, adjustment_id) <= CASE WHEN status IN ('corrected', 'approved', 'undone') THEN 1 ELSE 0 END)
);
CREATE UNIQUE INDEX IF NOT EXISTS counts_one_waiting ON invex.counts (location_id, product_id) WHERE status = 'waiting';
CREATE INDEX IF NOT EXISTS idx_counts_product ON invex.counts (product_id, location_id, made_at);
CREATE INDEX IF NOT EXISTS idx_counts_order ON invex.counts (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_counts_adjustment ON invex.counts (adjustment_id) WHERE adjustment_id IS NOT NULL;

CREATE OR REPLACE TRIGGER trg_audit_counts AFTER INSERT OR UPDATE OR DELETE ON invex.counts
    FOR EACH ROW EXECUTE FUNCTION invex.fn_audit_row();

INSERT INTO invex.reason_codes (code, description, adjustment_type) VALUES ('COUNT', 'Count', 'BOTH') ON CONFLICT (code) DO NOTHING;

ALTER TABLE invex.stock_adjustments
    ALTER COLUMN user_id DROP NOT NULL,
    DROP CONSTRAINT IF EXISTS stock_adjustments_owner_check,
    ADD CONSTRAINT stock_adjustments_owner_check CHECK (num_nonnulls(user_id, device_id) > 0);

ALTER TABLE invex.stock_reviews
    DROP CONSTRAINT IF EXISTS stock_reviews_kind_check,
    ADD CONSTRAINT stock_reviews_kind_check
        CHECK (kind IN ('short', 'expired_lot', 'lot_changed', 'clock', 'write_off', 'held', 'person', 'no_barcode', 'label_used',
                        'other_product', 'pack_size', 'transfer_difference', 'separate_delivery', 'count_difference', 'count_changed',
                        'counted_twice')); -- of 028, so that this file can run again after it

-- ---------------------------------------------------------------- what to count today

ALTER TABLE invex.locations
    ADD COLUMN IF NOT EXISTS daily_counts INTEGER NOT NULL DEFAULT 0 CONSTRAINT locations_daily_counts_check CHECK (daily_counts BETWEEN 0 AND 50);

CREATE TABLE IF NOT EXISTS invex.count_tasks (
    location_id INTEGER NOT NULL REFERENCES invex.locations(id),
    day         DATE    NOT NULL,
    product_id  INTEGER NOT NULL REFERENCES invex.products(id),
    count_id    INTEGER REFERENCES invex.counts(id),
    PRIMARY KEY (location_id, day, product_id)
);

CREATE OR REPLACE VIEW invex.open_counts AS
SELECT location_id, product_id FROM invex.count_tasks
 WHERE day = (now() AT TIME ZONE 'Asia/Manila')::date AND count_id IS NULL;

-- The records that took all there was of such a product, because more was asked for: what they took says how many there were.
-- `source` as in stock_movements (TRANSFER for both ends), or WRITE_OFF with the number of the record.
CREATE OR REPLACE VIEW invex.open_shorts AS
SELECT DISTINCT r.location_id, r.product_id, x.source, x.id
  FROM invex.open_counts o
  JOIN invex.stock_reviews r ON r.kind = 'short' AND r.product_id = o.product_id AND r.location_id = o.location_id
  LEFT JOIN invex.stock_reviews w ON w.kind = 'write_off' AND w.submission_id = r.submission_id AND w.product_id = r.product_id
 CROSS JOIN LATERAL (VALUES ('ORDER', r.order_id::text), ('TRANSFER', r.transfer_id::text), ('ADJUSTMENT', w.adjustment_id::text), ('WRITE_OFF', w.submission_id::text)) x(source, id)
 WHERE x.id IS NOT NULL;

-- ---------------------------------------------------------------- Ask

-- As in 024.
CREATE OR REPLACE VIEW invex.ask_v_stock WITH (security_barrier) AS
SELECT invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product, p.sku, c.name AS category, l.name AS location,
       CASE WHEN NOT hidden.yes THEN ps.usable END AS on_hand, ps.low_level, ps.fill_level, p.unit_of_measure, CASE WHEN NOT hidden.yes THEN ps.expired END AS expired
  FROM invex.vw_usable_stock ps
  JOIN invex.products p ON p.id = ps.product_id AND p.is_deleted = FALSE
  JOIN invex.locations l ON l.id = ps.location_id AND l.is_deleted = FALSE
  LEFT JOIN invex.categories c ON c.id = p.category_id AND c.is_deleted = FALSE
 CROSS JOIN LATERAL (SELECT COALESCE(current_setting('ask.role', true), '') NOT IN ('super_admin', 'admin')
        AND EXISTS (SELECT 1 FROM invex.open_counts o WHERE o.product_id = ps.product_id AND o.location_id = ps.location_id) AS yes) hidden
 WHERE (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR ps.location_id = NULLIF(current_setting('ask.location_id', true), '')::int);

-- As in 021.
CREATE OR REPLACE VIEW invex.ask_v_batches WITH (security_barrier) AS
SELECT invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product, pb.batch_no, l.name AS location,
       CASE WHEN current_setting('ask.role', true) IN ('super_admin', 'admin')
              OR NOT EXISTS (SELECT 1 FROM invex.open_counts o WHERE o.product_id = pb.product_id AND o.location_id = pb.location_id) THEN pb.quantity END AS quantity,
       pb.expiry_date, (pb.expiry_date - (now() AT TIME ZONE 'Asia/Manila')::date)::int AS days_until_expiry
  FROM invex.product_batches pb
  JOIN invex.products p ON p.id = pb.product_id AND p.is_deleted = FALSE
  JOIN invex.locations l ON l.id = pb.location_id AND l.is_deleted = FALSE
 WHERE pb.is_deleted = FALSE
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR pb.location_id = NULLIF(current_setting('ask.location_id', true), '')::int);

-- As in 025.
CREATE OR REPLACE VIEW invex.ask_v_orders WITH (security_barrier) AS
SELECT o.order_date, o.order_type, o.reference_no, sl.name AS from_location, dl.name AS to_location,
       COUNT(oi.id)::int AS item_count, CASE WHEN bool_or(COALESCE(current_setting('ask.role', true), '') NOT IN ('super_admin', 'admin')
              AND EXISTS (SELECT 1 FROM invex.open_shorts z WHERE z.product_id = oi.product_id AND z.location_id = COALESCE(o.source_location_id, o.destination_location_id) AND z.source = 'ORDER' AND z.id = o.id::text)) IS NOT TRUE THEN COALESCE(SUM(oi.quantity), 0)::bigint END AS total_quantity
  FROM invex.orders o
  LEFT JOIN invex.locations sl ON sl.id = o.source_location_id
  LEFT JOIN invex.locations dl ON dl.id = o.destination_location_id
  LEFT JOIN invex.order_items oi ON oi.order_id = o.id AND oi.is_deleted = FALSE
 WHERE o.is_deleted = FALSE
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR o.source_location_id = NULLIF(current_setting('ask.location_id', true), '')::int
        OR o.destination_location_id = NULLIF(current_setting('ask.location_id', true), '')::int)
 GROUP BY o.id, sl.name, dl.name
UNION ALL
SELECT t.sent_at::timestamp, 'TRANSFER'::VARCHAR(20), ('TRANSFER-' || t.id)::VARCHAR(50), sl.name, dl.name, COUNT(i.id)::int,
       CASE WHEN current_setting('ask.role', true) IN ('super_admin', 'admin') OR (t.received_at IS NOT NULL
                 OR t.from_location_id = NULLIF(current_setting('ask.location_id', true), '')::int)
                 AND bool_or(EXISTS (SELECT 1 FROM invex.open_shorts z WHERE z.product_id = i.product_id AND z.location_id = NULLIF(current_setting('ask.location_id', true), '')::int AND z.source = 'TRANSFER' AND z.id = t.id::text)) IS NOT TRUE
            THEN COALESCE(SUM(i.sent), 0)::bigint END
  FROM invex.transfers t
  JOIN invex.locations sl ON sl.id = t.from_location_id
  JOIN invex.locations dl ON dl.id = t.to_location_id
  LEFT JOIN invex.transfer_items i ON i.transfer_id = t.id AND i.sent IS NOT NULL
 WHERE t.sent_at IS NOT NULL AND t.status <> 'cancelled'
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR t.from_location_id = NULLIF(current_setting('ask.location_id', true), '')::int
        OR t.to_location_id = NULLIF(current_setting('ask.location_id', true), '')::int)
 GROUP BY t.id, sl.name, dl.name;

CREATE OR REPLACE VIEW invex.ask_v_order_lines WITH (security_barrier) AS
SELECT o.order_date, o.order_type, o.reference_no, invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product,
       CASE WHEN NOT (COALESCE(current_setting('ask.role', true), '') NOT IN ('super_admin', 'admin')
              AND EXISTS (SELECT 1 FROM invex.open_shorts z WHERE z.product_id = oi.product_id AND z.location_id = COALESCE(o.source_location_id, o.destination_location_id) AND z.source = 'ORDER' AND z.id = o.id::text)) THEN oi.quantity END AS quantity,
       sl.name AS from_location, dl.name AS to_location
  FROM invex.order_items oi
  JOIN invex.orders o ON o.id = oi.order_id AND o.is_deleted = FALSE
  JOIN invex.products p ON p.id = oi.product_id AND p.is_deleted = FALSE
  LEFT JOIN invex.locations sl ON sl.id = o.source_location_id
  LEFT JOIN invex.locations dl ON dl.id = o.destination_location_id
 WHERE oi.is_deleted = FALSE
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR o.source_location_id = NULLIF(current_setting('ask.location_id', true), '')::int
        OR o.destination_location_id = NULLIF(current_setting('ask.location_id', true), '')::int)
UNION ALL
SELECT t.sent_at::timestamp, 'TRANSFER'::VARCHAR(20), ('TRANSFER-' || t.id)::VARCHAR(50), invex.fn_product_label(p.name, p.strength)::VARCHAR(100),
       CASE WHEN current_setting('ask.role', true) IN ('super_admin', 'admin') OR (t.received_at IS NOT NULL
                 OR t.from_location_id = NULLIF(current_setting('ask.location_id', true), '')::int)
                 AND NOT EXISTS (SELECT 1 FROM invex.open_shorts z WHERE z.product_id = i.product_id AND z.location_id = NULLIF(current_setting('ask.location_id', true), '')::int AND z.source = 'TRANSFER' AND z.id = t.id::text)
            THEN i.sent END,
       sl.name, dl.name
  FROM invex.transfer_items i
  JOIN invex.transfers t ON t.id = i.transfer_id
  JOIN invex.products p ON p.id = i.product_id AND p.is_deleted = FALSE
  JOIN invex.locations sl ON sl.id = t.from_location_id
  JOIN invex.locations dl ON dl.id = t.to_location_id
 WHERE i.sent IS NOT NULL AND t.status <> 'cancelled'
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR t.from_location_id = NULLIF(current_setting('ask.location_id', true), '')::int
        OR t.to_location_id = NULLIF(current_setting('ask.location_id', true), '')::int);

-- As in 021.
CREATE OR REPLACE VIEW invex.ask_v_adjustments WITH (security_barrier) AS
SELECT a.adjustment_date AS adjusted_at, invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product, l.name AS location, tl.name AS to_location,
       a.adjustment_type,
       CASE WHEN NOT (COALESCE(current_setting('ask.role', true), '') NOT IN ('super_admin', 'admin')
              AND EXISTS (SELECT 1 FROM invex.open_shorts z WHERE z.product_id = a.product_id AND z.location_id = a.location_id AND z.source = 'ADJUSTMENT' AND z.id = a.id::text)) THEN a.quantity_change END AS quantity,
       rc.code AS reason_code
  FROM invex.stock_adjustments a
  JOIN invex.products p ON p.id = a.product_id AND p.is_deleted = FALSE
  JOIN invex.locations l ON l.id = a.location_id AND l.is_deleted = FALSE
  LEFT JOIN invex.locations tl ON tl.id = a.to_location_id
  LEFT JOIN invex.reason_codes rc ON rc.id = a.reason_code_id
 WHERE a.is_deleted = FALSE
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR a.location_id = NULLIF(current_setting('ask.location_id', true), '')::int
        OR a.to_location_id = NULLIF(current_setting('ask.location_id', true), '')::int);

-- ---------------------------------------------------------------- lots

-- As in 024, with the name the page has now.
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
    RAISE EXCEPTION 'Lot % is there with other dates. Change its date on the Lots page first.', p_batch_no;
END;
$$;

-- ---------------------------------------------------------------- who may use them

REVOKE ALL ON invex.counts, invex.count_tasks, invex.open_counts, invex.open_shorts FROM PUBLIC;

-- Supabase's API roles too, by name (as 010 does), in case default privileges on invex ever grant them.
DO $$
DECLARE
  api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    EXECUTE format('REVOKE ALL ON invex.counts, invex.count_tasks, invex.open_counts, invex.open_shorts FROM %I', api_role);
    EXECUTE format('REVOKE ALL ON SEQUENCE invex.counts_id_seq FROM %I', api_role);
  END LOOP;
END $$;

-- Run again on a database that has later parts, this file puts older versions back: say which files have to follow.
DO $$
DECLARE
  later text;
BEGIN
  SELECT string_agg(file, ', ' ORDER BY file) INTO later
    FROM (VALUES ('027_system_health.sql', 'invex.backup_runs'), ('028_count_between.sql', 'invex.idx_stock_reviews_write_offs')) AS f(file, makes) WHERE to_regclass(makes) IS NOT NULL;
  IF later IS NOT NULL THEN
    RAISE NOTICE 'Older versions are back. Run these again now, in this order: %', later;
  END IF;
END $$;

COMMIT;
