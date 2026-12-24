-- 023: levels per site, the restock list, hourly notifications, push, box labels.
--   1. product_stock.low_level / fill_level replace products.reorder_level: the item is low at a site when what can be used there
--      is at or under low_level, and is ordered up to fill_level. fill_level 0: never on the restock list. Every product keeps
--      its old level at each site it has a stock row at (at every site when it was never stocked anywhere); fill = 2 x low.
--      The column goes, so every view and function that read it is built again here.
--   2. fn_restock is the one place that says what is low: usable = stock minus expired lots. restock_orders is what is on its
--      way; restock_receipts notes which stock in filled which order, so undoing it takes back exactly that. An order closes
--      when it is complete, or by itself when the item is no longer low (trg_restock_settle, at commit, whatever changed it).
--   3. locations.open_time / close_time (Asia/Manila), and restock_sends: one row per site and hour, so an hour is sent once.
--   4. notification_reads: reading an alert is per person. notifications.is_read goes; a solved alert is one whose dedup_key
--      starts with 'resolved:'.
--   5. push_subscriptions: a browser that wants notifications. It belongs to a session (so to a person or a shared device), and
--      goes when that session ends.
--   6. box_labels: a sticker with its own code per box. order_items.label_id, stock_reviews.label_id, the review kind label_used.
-- One transaction, giving up after 5s of waiting for a lock (see 005). Idempotent.
-- Run it together with deploying the code that uses it: the older code reads the columns this one removes.
-- Tests: database/tests/migration023.test.js, restock.test.js, restockSend.test.js, push.test.js, labels.test.js (pnpm test).

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------- levels

ALTER TABLE invex.product_stock
    ADD COLUMN IF NOT EXISTS low_level  INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS fill_level INTEGER NOT NULL DEFAULT 0,
    DROP CONSTRAINT IF EXISTS product_stock_levels_check,
    ADD CONSTRAINT product_stock_levels_check CHECK (low_level >= 0 AND fill_level >= low_level);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'invex' AND table_name = 'products' AND column_name = 'reorder_level') THEN
    UPDATE invex.product_stock ps
       SET low_level = p.reorder_level, fill_level = LEAST(p.reorder_level * 2::bigint, 2147483647)
      FROM invex.products p
     WHERE p.id = ps.product_id AND p.reorder_level > 0;
    INSERT INTO invex.product_stock (product_id, location_id, quantity, low_level, fill_level)
    SELECT p.id, l.id, 0, p.reorder_level, LEAST(p.reorder_level * 2::bigint, 2147483647)
      FROM invex.products p CROSS JOIN invex.locations l
     WHERE p.reorder_level > 0 AND NOT p.is_deleted AND NOT l.is_deleted
       AND NOT EXISTS (SELECT 1 FROM invex.product_stock ps WHERE ps.product_id = p.id);
  END IF;
END $$;

-- What reads the column. CREATE OR REPLACE cannot take a column out of a view or change what a function returns.
DROP VIEW IF EXISTS invex.vw_low_stock, invex.vw_stock_forecast, invex.ask_v_stock, invex.ask_v_products, invex.active_products;
DROP FUNCTION IF EXISTS invex.fn_get_low_stock(INTEGER);
ALTER TABLE invex.products DROP COLUMN IF EXISTS reorder_level;

CREATE VIEW invex.active_products AS
SELECT id, name, sku, category_id, supplier_id, unit_price, track_expiry, unit_of_measure, is_deleted, deleted_at, created_at,
       notes, strength, form, maker, is_controlled, front_text, back_text
  FROM invex.products
 WHERE is_deleted = FALSE;

-- As in 021, with the site's own levels.
CREATE VIEW invex.vw_stock_forecast AS
WITH usage AS (
  SELECT p.id AS product_id, p.sku, invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product_name,
         p.unit_of_measure, l.id AS location_id, l.name AS location_name,
         ps.quantity AS on_hand, ps.low_level, ps.fill_level,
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
       on_hand, low_level, fill_level, avg_daily_usage, days_left,
       today + days_left AS runs_out_on, usage_last_14, usage_prev_14,
       CASE
         WHEN avg_daily_usage IS NULL OR first_out_on > today - 27 THEN NULL
         WHEN usage_last_14 > usage_prev_14 * 1.25 THEN 'up'
         WHEN usage_last_14 < usage_prev_14 * 0.75 THEN 'down'
         ELSE 'steady'
       END AS trend
FROM remaining;

CREATE VIEW invex.ask_v_stock WITH (security_barrier) AS
SELECT invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product, p.sku, c.name AS category, l.name AS location,
       ps.quantity AS on_hand, ps.low_level, ps.fill_level, p.unit_of_measure
  FROM invex.product_stock ps
  JOIN invex.products p ON p.id = ps.product_id AND p.is_deleted = FALSE
  JOIN invex.locations l ON l.id = ps.location_id AND l.is_deleted = FALSE
  LEFT JOIN invex.categories c ON c.id = p.category_id AND c.is_deleted = FALSE
 WHERE (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR ps.location_id = NULLIF(current_setting('ask.location_id', true), '')::int);

CREATE VIEW invex.ask_v_products WITH (security_barrier) AS
SELECT invex.fn_product_label(p.name, p.strength)::VARCHAR(100) AS product, p.sku, c.name AS category, p.unit_of_measure, p.track_expiry
  FROM invex.products p
  LEFT JOIN invex.categories c ON c.id = p.category_id AND c.is_deleted = FALSE
 WHERE p.is_deleted = FALSE
   AND (NULLIF(current_setting('ask.location_id', true), '')::int IS NULL
        OR EXISTS (SELECT 1 FROM invex.product_stock ps
                    WHERE ps.product_id = p.id
                      AND ps.location_id = NULLIF(current_setting('ask.location_id', true), '')::int));

GRANT SELECT ON invex.ask_v_stock, invex.ask_v_products TO invex_ask_reader;

-- ---------------------------------------------------------------- the restock list

CREATE TABLE IF NOT EXISTS invex.restock_orders (
    id            SERIAL      PRIMARY KEY,
    product_id    INTEGER     NOT NULL REFERENCES invex.products(id),
    location_id   INTEGER     NOT NULL REFERENCES invex.locations(id),
    quantity      INTEGER     NOT NULL CHECK (quantity > 0),
    received      INTEGER     NOT NULL DEFAULT 0,
    expected_date DATE        NOT NULL,
    ordered_by    INTEGER     NOT NULL REFERENCES invex.users(id),
    ordered_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    status        VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'arrived', 'cancelled')),
    closed_at     TIMESTAMPTZ,
    CONSTRAINT restock_orders_received_check CHECK (received BETWEEN 0 AND quantity),
    CONSTRAINT restock_orders_closed_check CHECK ((status = 'open') = (closed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_restock_orders_open ON invex.restock_orders (product_id, location_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS invex.restock_receipts (
    restock_order_id INTEGER NOT NULL REFERENCES invex.restock_orders(id),
    order_id         INTEGER NOT NULL REFERENCES invex.orders(id),
    quantity         INTEGER NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (order_id, restock_order_id)
);

-- What is low, at one site or at all of them, on the Manila day p_today. An order still to come that is expected today or
-- later keeps the item quiet ('ordered'); one that should have been here makes it 'late'.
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
    SELECT ps.product_id, ps.location_id, ps.low_level, ps.fill_level, ps.quantity, lots.expired, ps.quantity - lots.expired,
           LEAST(coming.quantity, 2147483647)::INTEGER,
           GREATEST(ps.fill_level - (ps.quantity - lots.expired) - coming.quantity, 0)::INTEGER,
           CASE WHEN o.id IS NULL THEN 'to_order' WHEN o.expected_date >= p_today THEN 'ordered' ELSE 'late' END,
           o.id, o.expected_date, o.ordered_by, o.ordered_at
      FROM invex.product_stock ps
      JOIN invex.active_products p ON p.id = ps.product_id
      JOIN invex.active_locations l ON l.id = ps.location_id
     CROSS JOIN LATERAL (
           SELECT LEAST(COALESCE(SUM(b.quantity), 0), ps.quantity)::INTEGER AS expired
             FROM invex.product_batches b
            WHERE b.product_id = ps.product_id AND b.location_id = ps.location_id AND NOT b.is_deleted AND b.expiry_date < p_today) lots
     CROSS JOIN LATERAL (
           SELECT COALESCE(SUM(r.quantity - r.received), 0) AS quantity FROM invex.restock_orders r
            WHERE r.product_id = ps.product_id AND r.location_id = ps.location_id AND r.status = 'open') coming
      LEFT JOIN LATERAL (
           SELECT r.id, r.expected_date, r.ordered_by, r.ordered_at FROM invex.restock_orders r
            WHERE r.product_id = ps.product_id AND r.location_id = ps.location_id AND r.status = 'open'
            ORDER BY r.expected_date DESC, r.id DESC LIMIT 1) o ON TRUE
     WHERE ps.fill_level > 0
       AND ps.quantity - lots.expired <= ps.low_level
       AND (p_location_id IS NULL OR ps.location_id = p_location_id);
$$;

CREATE FUNCTION invex.fn_get_low_stock(p_location_id INTEGER DEFAULT NULL)
RETURNS TABLE (
    product_id    INTEGER,
    sku           VARCHAR,
    product_name  VARCHAR,
    location_name VARCHAR,
    current_stock INTEGER,
    low_level     INTEGER,
    fill_level    INTEGER
)
LANGUAGE sql STABLE AS $$
    SELECT p.id, p.sku, invex.fn_product_label(p.name, p.strength), l.name, r.usable, r.low_level, r.fill_level
      FROM invex.fn_restock(p_location_id) r
      JOIN invex.products p ON p.id = r.product_id
      JOIN invex.locations l ON l.id = r.location_id
     ORDER BY r.usable - r.low_level, p.name, l.name;
$$;

-- When an item is not low any more its open orders are done with. Checked once at commit, so it does not matter which part of
-- the app changed the stock, the levels or a lot's date, or in what order.
CREATE OR REPLACE FUNCTION invex.trg_restock_settle()
RETURNS TRIGGER AS $$
BEGIN
    UPDATE invex.restock_orders o
       SET status = 'arrived', closed_at = now()
     WHERE o.product_id = NEW.product_id AND o.location_id = NEW.location_id AND o.status = 'open'
       AND NOT EXISTS (SELECT 1 FROM invex.fn_restock(NEW.location_id) r WHERE r.product_id = NEW.product_id);
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_restock_settle ON invex.product_stock;
CREATE CONSTRAINT TRIGGER trg_restock_settle AFTER UPDATE OF quantity, low_level, fill_level ON invex.product_stock
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invex.trg_restock_settle();
DROP TRIGGER IF EXISTS trg_restock_settle ON invex.product_batches;
CREATE CONSTRAINT TRIGGER trg_restock_settle AFTER UPDATE OF expiry_date ON invex.product_batches
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invex.trg_restock_settle();

-- ---------------------------------------------------------------- hourly sending

ALTER TABLE invex.locations
    ADD COLUMN IF NOT EXISTS open_time  TIME NOT NULL DEFAULT '09:00',
    ADD COLUMN IF NOT EXISTS close_time TIME NOT NULL DEFAULT '18:00';

-- sent and failed stay empty when the server stopped half way: that hour is not sent again.
CREATE TABLE IF NOT EXISTS invex.restock_sends (
    location_id INTEGER     NOT NULL REFERENCES invex.locations(id),
    hour        TIMESTAMPTZ NOT NULL,
    items       INTEGER     NOT NULL,
    sent        INTEGER,
    failed      INTEGER,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (location_id, hour)
);

ALTER TABLE invex.notifications
    DROP CONSTRAINT IF EXISTS notifications_type_check,
    ADD CONSTRAINT notifications_type_check
        CHECK (type IN ('LOW_STOCK', 'OUT_OF_STOCK', 'EXPIRING_BATCH', 'EXPIRED_BATCH', 'RESTOCK'));

CREATE TABLE IF NOT EXISTS invex.notification_reads (
    notification_id INTEGER     NOT NULL REFERENCES invex.notifications(id) ON DELETE CASCADE,
    user_id         INTEGER     NOT NULL REFERENCES invex.users(id) ON DELETE CASCADE,
    read_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (notification_id, user_id)
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'invex' AND table_name = 'notifications' AND column_name = 'is_read') THEN
    INSERT INTO invex.notification_reads (notification_id, user_id)
    SELECT n.id, u.id FROM invex.notifications n CROSS JOIN invex.users u
     WHERE n.is_read AND n.dedup_key NOT LIKE 'resolved:%' AND NOT u.is_deleted AND u.disabled_at IS NULL
        ON CONFLICT DO NOTHING;
    ALTER TABLE invex.notifications DROP COLUMN is_read; -- and its index
  END IF;
END $$;

-- The keys are the browser's: whoever has them can write to it. Never log them.
CREATE TABLE IF NOT EXISTS invex.push_subscriptions (
    id         SERIAL       PRIMARY KEY,
    session_id INTEGER      NOT NULL REFERENCES invex.sessions(id) ON DELETE CASCADE,
    endpoint   TEXT         NOT NULL UNIQUE,
    p256dh     VARCHAR(100) NOT NULL,
    auth       VARCHAR(50)  NOT NULL,
    user_agent VARCHAR(200),
    created_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
    last_ok_at TIMESTAMPTZ,
    fail_count INTEGER      NOT NULL DEFAULT 0,
    last_error VARCHAR(100)
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_session ON invex.push_subscriptions (session_id);

CREATE OR REPLACE FUNCTION invex.trg_sessions_end_push()
RETURNS TRIGGER AS $$
BEGIN
    DELETE FROM invex.push_subscriptions WHERE session_id = NEW.id;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE OR REPLACE TRIGGER trg_sessions_end_push AFTER UPDATE OF ended_at ON invex.sessions
    FOR EACH ROW WHEN (NEW.ended_at IS NOT NULL) EXECUTE FUNCTION invex.trg_sessions_end_push();

-- ---------------------------------------------------------------- box labels

-- lot and expiry are what the sticker says, both may be empty; batch_id is the lot the box went into when it was received.
CREATE TABLE IF NOT EXISTS invex.box_labels (
    id          SERIAL      PRIMARY KEY,
    code        VARCHAR(20) NOT NULL UNIQUE CHECK (code ~ '^IVX-[A-Z2-7]{16}$'),
    product_id  INTEGER     NOT NULL REFERENCES invex.products(id),
    pieces      INTEGER     NOT NULL CHECK (pieces > 0),
    pieces_left INTEGER     NOT NULL,
    lot         VARCHAR(50),
    expiry      DATE,
    status      VARCHAR(20) NOT NULL DEFAULT 'printed' CHECK (status IN ('printed', 'in_stock', 'empty', 'void')),
    location_id INTEGER     REFERENCES invex.locations(id),
    batch_id    INTEGER     REFERENCES invex.product_batches(id),
    received_at TIMESTAMPTZ,
    created_by  INTEGER     NOT NULL REFERENCES invex.users(id),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT box_labels_pieces_left_check CHECK (pieces_left BETWEEN 0 AND pieces),
    CONSTRAINT box_labels_received_check CHECK ((received_at IS NULL) = (location_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_box_labels_product ON invex.box_labels (product_id);
CREATE INDEX IF NOT EXISTS idx_box_labels_usable ON invex.box_labels (location_id) WHERE status IN ('printed', 'in_stock');

ALTER TABLE invex.order_items ADD COLUMN IF NOT EXISTS label_id INTEGER REFERENCES invex.box_labels(id);
ALTER TABLE invex.stock_reviews
    ADD COLUMN IF NOT EXISTS label_id INTEGER REFERENCES invex.box_labels(id),
    DROP CONSTRAINT IF EXISTS stock_reviews_kind_check,
    ADD CONSTRAINT stock_reviews_kind_check
        CHECK (kind IN ('short', 'expired_lot', 'lot_changed', 'clock', 'write_off', 'held', 'person', 'no_barcode', 'label_used'));
CREATE INDEX IF NOT EXISTS idx_stock_reviews_label ON invex.stock_reviews (label_id) WHERE label_id IS NOT NULL;

-- ---------------------------------------------------------------- who may use them

REVOKE ALL ON invex.restock_orders, invex.restock_receipts, invex.restock_sends, invex.notification_reads,
    invex.push_subscriptions, invex.box_labels FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION invex.fn_restock(INTEGER, DATE), invex.fn_get_low_stock(INTEGER),
    invex.trg_restock_settle(), invex.trg_sessions_end_push() FROM PUBLIC;

-- Supabase's API roles too, by name (as 010 does), in case default privileges on invex ever grant them.
DO $$
DECLARE
  api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    EXECUTE format('REVOKE ALL ON invex.restock_orders, invex.restock_receipts, invex.restock_sends, invex.notification_reads,
      invex.push_subscriptions, invex.box_labels, invex.active_products, invex.vw_stock_forecast, invex.ask_v_stock, invex.ask_v_products FROM %I', api_role);
    EXECUTE format('REVOKE ALL ON SEQUENCE invex.restock_orders_id_seq, invex.push_subscriptions_id_seq, invex.box_labels_id_seq FROM %I', api_role);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION invex.fn_restock(integer, date), invex.fn_get_low_stock(integer),
      invex.trg_restock_settle(), invex.trg_sessions_end_push() FROM %I', api_role);
  END LOOP;
END $$;

-- Run again on a database that has later parts, this file puts older versions back: say which files have to follow.
DO $$
DECLARE
  later text;
BEGIN
  SELECT string_agg(file, ', ' ORDER BY file) INTO later
    FROM (VALUES ('024_what_if_fixes.sql', 'invex.vw_usable_stock'), ('025_transfers.sql', 'invex.transfers'), ('026_counts.sql', 'invex.counts'), ('027_system_health.sql', 'invex.backup_runs'), ('028_count_between.sql', 'invex.idx_stock_reviews_write_offs')) AS f(file, makes) WHERE to_regclass(makes) IS NOT NULL;
  IF later IS NOT NULL THEN
    RAISE NOTICE 'Older versions are back. Run these again now, in this order: %', later;
  END IF;
END $$;

COMMIT;
