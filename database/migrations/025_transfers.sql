-- 025: transfers in two steps: request (optional), send, on the way, receive.
--   1. transfers, transfer_items (one row per product) and transfer_lots (the lots that travel, and the box labels with
--      them). What is sent leaves the sending site at once and is at neither site until it is received. The database refuses
--      that one person sends and receives, unless an admin gives a reason, and that somebody sends what they asked for.
--      transfer_items.received is what was counted and never changes; what became of the missing pieces is missing_outcome.
--   2. stock_movements, ask_v_orders and ask_v_order_lines read the new transfers too. Ask gives people of the receiving
--      site no number before their count.
--   3. The instant transfer goes: sp_transfer_stock, fn_move_batches, type TRANSFER in sp_adjust_stock (which loses its
--      destination) and two views nobody reads any more. Rows made by it stay, and stay readable.
--   4. stock_reviews.transfer_id and the kinds transfer_difference and separate_delivery; the label status in_transit; the
--      notification type TRANSFER.
--   5. A box never holds more than its lot, whatever took the pieces (a correction, an undo, a stock out without its label).
--   6. sp_soft_delete_product refuses a product that is in a transfer that is not finished.
-- One transaction, giving up after 5s of waiting for a lock (see 005). Idempotent.
-- Run it together with deploying the code that uses it: the older code calls the procedure this one removes.
-- Tests: database/tests/migration025.test.js, transfers.test.js, transferBlind.test.js, transferReminder.test.js (pnpm test).

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------- transfers

CREATE TABLE IF NOT EXISTS invex.transfers (
    id                  SERIAL       PRIMARY KEY,
    from_location_id    INTEGER      NOT NULL REFERENCES invex.locations(id),
    to_location_id      INTEGER      NOT NULL REFERENCES invex.locations(id),
    status              VARCHAR(20)  NOT NULL,
    note                VARCHAR(500),
    requested_by        INTEGER      REFERENCES invex.users(id),
    requested_device_id INTEGER      REFERENCES invex.devices(id),
    requested_at        TIMESTAMPTZ,
    sent_by             INTEGER      REFERENCES invex.users(id), -- empty: a shared device did not know who
    sent_device_id      INTEGER      REFERENCES invex.devices(id),
    sent_at             TIMESTAMPTZ,
    submission_id       VARCHAR(64), -- the record that sent it (submissions.key)
    received_by         INTEGER      REFERENCES invex.users(id),
    received_device_id  INTEGER      REFERENCES invex.devices(id),
    received_at         TIMESTAMPTZ,
    override_by         INTEGER      REFERENCES invex.users(id),
    override_reason     VARCHAR(500),
    stopped_by          INTEGER      REFERENCES invex.users(id), -- declined, taken back or cancelled
    stopped_device_id   INTEGER      REFERENCES invex.devices(id),
    stopped_at          TIMESTAMPTZ,
    stop_reason         VARCHAR(500),
    back_by             INTEGER      REFERENCES invex.users(id), -- cancelled on the way: who saw the stock come back
    back_device_id      INTEGER      REFERENCES invex.devices(id),
    back_at             TIMESTAMPTZ,
    reversal_of         INTEGER      UNIQUE REFERENCES invex.transfers(id),
    reminded_at         TIMESTAMPTZ,
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),
    CONSTRAINT transfers_status_check CHECK (status IN ('requested', 'declined', 'in_transit', 'received', 'short', 'cancelling', 'cancelled', 'reversed')),
    CONSTRAINT transfers_sites_check CHECK (from_location_id <> to_location_id),
    -- Somebody unknown can be the same person.
    CONSTRAINT transfers_own_request_check CHECK (requested_at IS NULL OR sent_at IS NULL OR COALESCE(requested_by <> sent_by, FALSE)),
    CONSTRAINT transfers_same_person_check CHECK (received_at IS NULL OR COALESCE(received_by <> sent_by, FALSE) OR (override_by IS NOT NULL AND COALESCE(btrim(override_reason), '') <> '')),
    CONSTRAINT transfers_sent_check CHECK (CASE status WHEN 'requested' THEN sent_at IS NULL WHEN 'declined' THEN sent_at IS NULL
        WHEN 'cancelled' THEN (sent_at IS NULL) = (back_at IS NULL) ELSE sent_at IS NOT NULL END),
    CONSTRAINT transfers_received_check CHECK ((received_at IS NOT NULL) = (status IN ('received', 'short', 'reversed')))
);
CREATE INDEX IF NOT EXISTS idx_transfers_from ON invex.transfers (from_location_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_to ON invex.transfers (to_location_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_open ON invex.transfers (status) WHERE status IN ('requested', 'in_transit', 'short', 'cancelling');
CREATE INDEX IF NOT EXISTS idx_transfers_submission ON invex.transfers (submission_id);

CREATE TABLE IF NOT EXISTS invex.transfer_items (
    id              SERIAL      PRIMARY KEY,
    transfer_id     INTEGER     NOT NULL REFERENCES invex.transfers(id) ON DELETE CASCADE,
    product_id      INTEGER     NOT NULL REFERENCES invex.products(id),
    requested       INTEGER,
    sent            INTEGER,    -- empty: asked for, and not sent
    received        INTEGER,    -- counted, at most what was sent
    missing_outcome VARCHAR(20) CHECK (missing_outcome IN ('found', 'returned', 'lost')),
    resolved_by     INTEGER     REFERENCES invex.users(id),
    resolved_at     TIMESTAMPTZ,
    UNIQUE (transfer_id, product_id),
    CONSTRAINT transfer_items_check CHECK (requested > 0 AND sent >= 0 AND received >= 0 AND received <= sent
        AND (received IS NULL OR sent IS NOT NULL) AND (missing_outcome IS NULL OR (received IS NOT NULL AND received < sent))
        AND (missing_outcome IS NULL) = (resolved_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_transfer_items_product ON invex.transfer_items (product_id);

CREATE TABLE IF NOT EXISTS invex.transfer_lots (
    id          SERIAL      PRIMARY KEY,
    item_id     INTEGER     NOT NULL REFERENCES invex.transfer_items(id) ON DELETE CASCADE,
    batch_id    INTEGER     REFERENCES invex.product_batches(id), -- at the sending site; empty: in no lot
    to_batch_id INTEGER     REFERENCES invex.product_batches(id), -- at the receiving site, once there
    lot         VARCHAR(50),
    expiry      DATE,
    label_id    INTEGER     REFERENCES invex.box_labels(id), -- the box that travels
    sent        INTEGER     NOT NULL CHECK (sent > 0),
    received    INTEGER     CHECK (received BETWEEN 0 AND sent)
);
CREATE INDEX IF NOT EXISTS idx_transfer_lots_item ON invex.transfer_lots (item_id);
CREATE INDEX IF NOT EXISTS idx_transfer_lots_label ON invex.transfer_lots (label_id) WHERE label_id IS NOT NULL;

CREATE OR REPLACE FUNCTION invex.trg_transfers_override()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.override_by IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM invex.users WHERE id = NEW.override_by AND role = 'admin' AND NOT is_deleted AND disabled_at IS NULL) THEN
        RAISE EXCEPTION 'Only an admin can let one person send and receive.';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE OR REPLACE TRIGGER trg_transfers_override BEFORE INSERT OR UPDATE OF override_by ON invex.transfers
    FOR EACH ROW EXECUTE FUNCTION invex.trg_transfers_override();

-- Every step sets the status; noting a reminder is not a step.
CREATE OR REPLACE TRIGGER trg_audit_transfers AFTER INSERT OR UPDATE OF status OR DELETE ON invex.transfers
    FOR EACH ROW EXECUTE FUNCTION invex.fn_audit_row();
CREATE OR REPLACE TRIGGER trg_audit_transfer_items AFTER INSERT OR UPDATE OR DELETE ON invex.transfer_items
    FOR EACH ROW EXECUTE FUNCTION invex.fn_audit_row();

-- ---------------------------------------------------------------- reviews, labels, notifications

ALTER TABLE invex.stock_reviews
    ADD COLUMN IF NOT EXISTS transfer_id INTEGER REFERENCES invex.transfers(id),
    DROP CONSTRAINT IF EXISTS stock_reviews_kind_check,
    ADD CONSTRAINT stock_reviews_kind_check
        CHECK (kind IN ('short', 'expired_lot', 'lot_changed', 'clock', 'write_off', 'held', 'person', 'no_barcode', 'label_used',
                        'other_product', 'pack_size', 'transfer_difference', 'separate_delivery'));
CREATE INDEX IF NOT EXISTS idx_stock_reviews_transfer ON invex.stock_reviews (transfer_id) WHERE transfer_id IS NOT NULL;

ALTER TABLE invex.box_labels
    DROP CONSTRAINT IF EXISTS box_labels_status_check,
    ADD CONSTRAINT box_labels_status_check CHECK (status IN ('printed', 'in_stock', 'in_transit', 'empty', 'void'));

CREATE INDEX IF NOT EXISTS idx_box_labels_batch ON invex.box_labels (batch_id);

-- Looked at when everything else is done: the lot changes before the box does.
CREATE OR REPLACE FUNCTION invex.trg_boxes_fit_lot()
RETURNS TRIGGER AS $$
DECLARE
    v_left INTEGER;
BEGIN
    SELECT CASE WHEN is_deleted THEN 0 ELSE quantity END INTO v_left FROM invex.product_batches WHERE id = NEW.id;
    UPDATE invex.box_labels
       SET pieces_left = v_left, status = CASE WHEN v_left = 0 AND status = 'in_stock' THEN 'empty' ELSE status END
     WHERE batch_id = NEW.id AND status IN ('in_stock', 'void') AND pieces_left > v_left;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_boxes_fit_lot ON invex.product_batches;
CREATE CONSTRAINT TRIGGER trg_boxes_fit_lot AFTER UPDATE ON invex.product_batches
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.quantity < OLD.quantity OR NEW.is_deleted > OLD.is_deleted)
    EXECUTE FUNCTION invex.trg_boxes_fit_lot();

ALTER TABLE invex.notifications
    DROP CONSTRAINT IF EXISTS notifications_type_check,
    ADD CONSTRAINT notifications_type_check
        CHECK (type IN ('LOW_STOCK', 'OUT_OF_STOCK', 'EXPIRING_BATCH', 'EXPIRED_BATCH', 'RESTOCK', 'WRONG_PINS', 'TRANSFER'));

-- ---------------------------------------------------------------- what reads transfers

-- As in database.sql, with the lots of the new transfers: out when sent, in when received or found, and back in at the
-- sending site when returned or cancelled. Lost pieces went out once and come in nowhere.
CREATE OR REPLACE VIEW invex.stock_movements AS
SELECT oi.id AS movement_id, o.order_date AS movement_date,
       CASE o.order_type WHEN 'IN' THEN oi.quantity WHEN 'OUT' THEN -oi.quantity ELSE 0 END AS quantity_change,
       oi.product_id, oi.batch_id, COALESCE(o.destination_location_id, o.source_location_id) AS location_id, o.user_id,
       NULL::INTEGER AS reason_code_id, 'ORDER'::TEXT AS source_type, o.id AS source_id, o.notes
  FROM invex.order_items oi
  JOIN invex.orders o ON oi.order_id = o.id
 WHERE o.is_deleted = FALSE AND (oi.is_deleted = FALSE OR oi.is_deleted IS NULL)
UNION ALL
SELECT sa.id, sa.adjustment_date, CASE sa.adjustment_type WHEN 'INCREASE' THEN sa.quantity_change WHEN 'DECREASE' THEN -sa.quantity_change END,
       sa.product_id, sa.batch_id, sa.location_id, sa.user_id, sa.reason_code_id, 'ADJUSTMENT'::TEXT, sa.id, sa.notes
  FROM invex.stock_adjustments sa
 WHERE sa.is_deleted = FALSE
UNION ALL
SELECT t.id, t.transferred_at, leg.change, t.product_id, t.batch_id, leg.location_id, t.transferred_by, NULL::INTEGER, leg.type, t.id, t.notes
  FROM invex.location_transfer_logs t
 CROSS JOIN LATERAL (VALUES (-t.quantity, t.from_location_id, 'TRANSFER_OUT'::TEXT), (t.quantity, t.to_location_id, 'TRANSFER_IN'::TEXT)) AS leg(change, location_id, type)
 WHERE t.is_deleted = FALSE
UNION ALL
SELECT x.id, leg.at::TIMESTAMP, leg.change, i.product_id, leg.batch_id, leg.location_id, leg.user_id, NULL::INTEGER,
       CASE WHEN leg.change < 0 THEN 'TRANSFER_OUT' ELSE 'TRANSFER_IN' END::TEXT, t.id, NULL::TEXT
  FROM invex.transfer_lots x
  JOIN invex.transfer_items i ON i.id = x.item_id
  JOIN invex.transfers t ON t.id = i.transfer_id
 CROSS JOIN LATERAL (VALUES
        (t.sent_at, -x.sent, x.batch_id, t.from_location_id, t.sent_by),
        (t.received_at, x.received, x.to_batch_id, t.to_location_id, t.received_by),
        (i.resolved_at, CASE i.missing_outcome WHEN 'found' THEN x.sent - x.received END, x.to_batch_id, t.to_location_id, i.resolved_by),
        (i.resolved_at, CASE i.missing_outcome WHEN 'returned' THEN x.sent - x.received END, x.batch_id, t.from_location_id, i.resolved_by),
        (t.back_at, x.sent, x.batch_id, t.from_location_id, t.back_by)) AS leg(at, change, batch_id, location_id, user_id)
 WHERE leg.at IS NOT NULL AND leg.change <> 0;

DROP VIEW IF EXISTS invex.transfer_log_details, invex.active_transfer_logs;

-- As in 024 and 021, with the new transfers. The number sent is empty for people of the receiving site until they counted.
CREATE OR REPLACE VIEW invex.ask_v_orders WITH (security_barrier) AS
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
 GROUP BY o.id, sl.name, dl.name
UNION ALL
SELECT t.sent_at::timestamp, 'TRANSFER'::VARCHAR(20), ('TRANSFER-' || t.id)::VARCHAR(50), sl.name, dl.name, COUNT(i.id)::int,
       CASE WHEN current_setting('ask.role', true) IN ('super_admin', 'admin') OR t.received_at IS NOT NULL
                 OR t.from_location_id = NULLIF(current_setting('ask.location_id', true), '')::int THEN COALESCE(SUM(i.sent), 0)::bigint END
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
        OR o.destination_location_id = NULLIF(current_setting('ask.location_id', true), '')::int)
UNION ALL
SELECT t.sent_at::timestamp, 'TRANSFER'::VARCHAR(20), ('TRANSFER-' || t.id)::VARCHAR(50), invex.fn_product_label(p.name, p.strength)::VARCHAR(100),
       CASE WHEN current_setting('ask.role', true) IN ('super_admin', 'admin') OR t.received_at IS NOT NULL
                 OR t.from_location_id = NULLIF(current_setting('ask.location_id', true), '')::int THEN i.sent END,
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

-- ---------------------------------------------------------------- the instant transfer goes

DROP PROCEDURE IF EXISTS invex.sp_transfer_stock(INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, TEXT, INTEGER);
DROP PROCEDURE IF EXISTS invex.sp_adjust_stock(INTEGER, INTEGER, TEXT, INTEGER, INTEGER, INTEGER, TEXT, INTEGER, INTEGER, INTEGER);
DROP FUNCTION IF EXISTS invex.fn_move_batches(INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, BOOLEAN);
DROP FUNCTION IF EXISTS invex.fn_batches_take(INTEGER, INTEGER, INTEGER, TEXT, BOOLEAN, INTEGER);

-- As in 024, at one site: from the named batch first (up to what it holds), the rest first-expiring-first, never below 0.
CREATE OR REPLACE FUNCTION invex.fn_batches_take(
    p_product_id  INTEGER,
    p_location_id INTEGER,
    p_qty         INTEGER,
    p_batch_no    TEXT,
    p_tracked     BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql AS $$
DECLARE
    v_batch RECORD;
    v_left  INTEGER := p_qty;
    v_take  INTEGER;
BEGIN
    FOR v_batch IN
        SELECT b.id, b.quantity
          FROM invex.product_batches b
         WHERE b.product_id = p_product_id AND b.location_id = p_location_id AND b.is_deleted = FALSE
           AND b.quantity > 0
           AND (p_tracked OR b.batch_no = p_batch_no)
         ORDER BY COALESCE(b.batch_no = p_batch_no, FALSE) DESC, b.expiry_date, b.id
           FOR UPDATE
    LOOP
        EXIT WHEN v_left = 0;
        v_take := LEAST(v_left, v_batch.quantity);
        UPDATE invex.product_batches SET quantity = quantity - v_take WHERE id = v_batch.id;
        v_left := v_left - v_take;
    END LOOP;
END;
$$;

-- As in 022, at one site.
CREATE OR REPLACE PROCEDURE invex.sp_adjust_stock(
    p_product_id          INTEGER,
    p_location_id         INTEGER,
    p_adjustment_type     TEXT,
    p_quantity            INTEGER,
    p_reason_code_id      INTEGER,
    p_user_id             INTEGER,
    p_notes               TEXT,
    p_batch_id            INTEGER,
    INOUT p_adjustment_id INTEGER DEFAULT NULL
)
LANGUAGE plpgsql AS $$
DECLARE
    v_available INTEGER;
    v_before    JSONB;
    v_lots      JSONB;
BEGIN
    PERFORM set_config('app.user_id', p_user_id::TEXT, true);

    IF p_adjustment_type IS NULL OR p_adjustment_type NOT IN ('INCREASE', 'DECREASE') THEN
        RAISE EXCEPTION 'An adjustment is INCREASE or DECREASE.';
    END IF;

    SELECT COALESCE(jsonb_object_agg(b.id, b.quantity), '{}') INTO v_before
      FROM invex.product_batches b
     WHERE b.product_id = p_product_id AND b.location_id = p_location_id;

    IF p_adjustment_type = 'INCREASE' THEN
        IF p_quantity IS NULL OR p_quantity <= 0 THEN
            RAISE EXCEPTION 'Quantity must be greater than 0.';
        END IF;
        INSERT INTO invex.product_stock (product_id, location_id, quantity)
        VALUES (p_product_id, p_location_id, p_quantity)
        ON CONFLICT (product_id, location_id)
        DO UPDATE SET quantity = invex.product_stock.quantity + EXCLUDED.quantity,
                      last_updated = CURRENT_TIMESTAMP;
        PERFORM invex.fn_sync_batches('add', p_product_id, p_location_id, p_quantity, p_batch_id);
    ELSE
        v_available := invex.fn_validate_stock_out(p_product_id, p_location_id, p_quantity);
        IF v_available < p_quantity THEN
            RAISE EXCEPTION 'Insufficient stock at location. Available: %, requested: %.', v_available, p_quantity;
        END IF;
        UPDATE invex.product_stock
           SET quantity = quantity - p_quantity, last_updated = CURRENT_TIMESTAMP
         WHERE product_id = p_product_id AND location_id = p_location_id;
        PERFORM invex.fn_sync_batches('remove', p_product_id, p_location_id, p_quantity, p_batch_id);
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object('batch_id', c.id, 'quantity', c.change) ORDER BY c.id), '[]') INTO v_lots
      FROM (SELECT b.id, b.quantity - COALESCE((v_before ->> b.id::TEXT)::INTEGER, 0) AS change
              FROM invex.product_batches b
             WHERE b.product_id = p_product_id AND b.location_id = p_location_id) c
     WHERE c.change <> 0;

    INSERT INTO invex.stock_adjustments
        (product_id, location_id, batch_id, adjustment_type, quantity_change, reason_code_id, notes, user_id, device_id, lots)
    VALUES (p_product_id, p_location_id, p_batch_id, p_adjustment_type, p_quantity, p_reason_code_id, p_notes, p_user_id,
            NULLIF(current_setting('app.device_id', true), '')::INTEGER, v_lots)
    RETURNING id INTO p_adjustment_id;
END;
$$;

-- ---------------------------------------------------------------- deleting a product

-- As in 024, and not while a transfer with it is open.
CREATE OR REPLACE PROCEDURE invex.sp_soft_delete_product(
    p_product_id INTEGER,
    p_user_id    INTEGER
)
LANGUAGE plpgsql AS $$
DECLARE
    v_pieces    TEXT;
    v_orders    TEXT;
    v_transfers TEXT;
    v_reviews   TEXT;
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

    -- Never how many: the receiving site has not counted them yet.
    SELECT ' ' || string_agg(DISTINCT format('a transfer from %s to %s', f.name, l.name), ', ') || ': finish or cancel it on the Transfers page.'
      INTO v_transfers
      FROM invex.transfers t JOIN invex.locations f ON f.id = t.from_location_id JOIN invex.locations l ON l.id = t.to_location_id
     WHERE t.status IN ('requested', 'in_transit', 'short', 'cancelling')
       AND EXISTS (SELECT 1 FROM invex.transfer_items i WHERE i.transfer_id = t.id AND i.product_id = p_product_id);

    -- A record that is kept whole ('held') has its products inside details.
    SELECT ' ' || string_agg(format('%s to review%s', r.n, ' at ' || r.name), ', ' ORDER BY r.name) || ': decide them first.'
      INTO v_reviews
      FROM (SELECT l.name, COUNT(*) AS n
              FROM invex.stock_reviews s LEFT JOIN invex.locations l ON l.id = s.location_id
             WHERE s.status = 'waiting'
               AND (s.product_id = p_product_id
                    OR s.details @> jsonb_build_object('items', jsonb_build_array(jsonb_build_object('product_id', p_product_id))))
             GROUP BY l.id, l.name) r;

    IF v_pieces IS NOT NULL OR v_orders IS NOT NULL OR v_transfers IS NOT NULL OR v_reviews IS NOT NULL THEN
        RAISE EXCEPTION '%', concat('This product cannot be deleted yet.', v_pieces, v_orders, v_transfers, v_reviews) USING ERRCODE = '55006';
    END IF;

    UPDATE invex.products SET is_deleted = TRUE WHERE id = p_product_id;
END;
$$;

-- ---------------------------------------------------------------- who may use them

REVOKE ALL ON invex.transfers, invex.transfer_items, invex.transfer_lots FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION invex.trg_transfers_override(), invex.trg_boxes_fit_lot(), invex.fn_batches_take(INTEGER, INTEGER, INTEGER, TEXT, BOOLEAN) FROM PUBLIC;
REVOKE EXECUTE ON PROCEDURE invex.sp_adjust_stock(INTEGER, INTEGER, TEXT, INTEGER, INTEGER, INTEGER, TEXT, INTEGER, INTEGER) FROM PUBLIC;

-- Supabase's API roles too, by name (as 010 does), in case default privileges on invex ever grant them.
DO $$
DECLARE
  api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    EXECUTE format('REVOKE ALL ON invex.transfers, invex.transfer_items, invex.transfer_lots FROM %I', api_role);
    EXECUTE format('REVOKE ALL ON SEQUENCE invex.transfers_id_seq, invex.transfer_items_id_seq, invex.transfer_lots_id_seq FROM %I', api_role);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION invex.trg_transfers_override(), invex.trg_boxes_fit_lot(), invex.fn_batches_take(integer, integer, integer, text, boolean) FROM %I', api_role);
    EXECUTE format('REVOKE EXECUTE ON PROCEDURE invex.sp_adjust_stock(integer, integer, text, integer, integer, integer, text, integer, integer) FROM %I', api_role);
  END LOOP;
END $$;

-- Run again on a database that has later parts, this file puts older versions back: say which files have to follow.
DO $$
DECLARE
  later text;
BEGIN
  SELECT string_agg(file, ', ' ORDER BY file) INTO later
    FROM (VALUES ('026_counts.sql', 'invex.counts'), ('027_system_health.sql', 'invex.backup_runs'), ('028_count_between.sql', 'invex.idx_stock_reviews_write_offs')) AS f(file, makes) WHERE to_regclass(makes) IS NOT NULL;
  IF later IS NOT NULL THEN
    RAISE NOTICE 'Older versions are back. Run these again now, in this order: %', later;
  END IF;
END $$;

COMMIT;
