-- 015: the five stock procedures now do what the app does, and the app calls them (backend/src/utils/callProcedure.js).
-- Before this they were tested but unused, and they had fallen behind the app: no batch sync (014) and no
-- fn_validate_stock_out. This migration:
--   1. moves the batch rules from backend/src/models/stockModel.js into the database (fn_sync_batches, fn_move_batches),
--      so the procedures and the app's remaining JS paths (order / adjustment reversal, import, TRANSFER orders) share
--      one definition;
--   2. adds fn_validate_stock_out, the check the first version left as a TODO;
--   3. defines the five procedures. The first version (007_procedures.sql, Nov 29) was removed: this file
--      replaced every procedure in it, with the same names and parameters.
-- Location SKUs stay in the app: callProcedure's `before` step runs stockModel.ensureLocationSku first, in the same
-- transaction, so every product_stock row a procedure touches already exists with its SKU.
-- None of these functions sets search_path: the triggers they fire must run with the caller's. Every name is qualified.
-- "Not found" refusals use SQLSTATE P0002, which callProcedure answers as 404; every other RAISE is a 400.
-- Idempotent. Tests: database/tests/procedures.test.js, batchSync.test.js, wiring.test.js (pnpm test).

-- ---------------------------------------------------------------- batches follow stock

-- Add to the named batch, else the INIT batch, else the earliest-expiring one, else a new INIT-<sku> that copies the
-- product's earliest INIT expiry. With no expiry anywhere (or a soft-deleted INIT row in the way) nothing is added.
-- For an untracked product (p_tracked false) only the named batch is touched.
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
    SELECT b.id INTO v_id
      FROM invex.product_batches b
     WHERE b.product_id = p_product_id AND b.location_id = p_location_id AND b.is_deleted = FALSE
       AND (p_tracked OR b.batch_no = p_batch_no)
     ORDER BY COALESCE(b.batch_no = p_batch_no, FALSE) DESC, (b.batch_no LIKE 'INIT-%') DESC, b.expiry_date, b.id
     LIMIT 1
       FOR UPDATE;

    IF FOUND THEN
        UPDATE invex.product_batches SET quantity = quantity + p_qty WHERE id = v_id;
        RETURN;
    END IF;
    IF NOT p_tracked THEN
        RETURN;
    END IF;

    INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
    SELECT p.id, p_location_id, 'INIT-' || p.sku, p_qty,
           (SELECT MIN(i.expiry_date) FROM invex.product_batches i
             WHERE i.product_id = p.id AND i.batch_no LIKE 'INIT-%' AND i.is_deleted = FALSE)
      FROM invex.products p
     WHERE p.id = p_product_id
       AND EXISTS (SELECT 1 FROM invex.product_batches i
                    WHERE i.product_id = p.id AND i.batch_no LIKE 'INIT-%' AND i.is_deleted = FALSE)
    ON CONFLICT (product_id, location_id, batch_no)
    DO UPDATE SET quantity = invex.product_batches.quantity + EXCLUDED.quantity
    WHERE invex.product_batches.is_deleted = FALSE;
END;
$$;

-- Take from the named batch first (up to what it holds), the rest first-expiring-first, never below 0.
-- With p_to_location_id each piece taken lands under the same batch_no there (an existing batch keeps its own
-- expiry; a soft-deleted one takes nothing). Returns how much landed at the destination (0 without one).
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
    v_hit   INTEGER;
    v_moved INTEGER := 0;
BEGIN
    FOR v_batch IN
        SELECT b.id, b.batch_no, b.expiry_date, b.quantity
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

        IF p_to_location_id IS NOT NULL THEN
            v_hit := NULL;
            INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
            VALUES (p_product_id, p_to_location_id, v_batch.batch_no, v_take, v_batch.expiry_date)
            ON CONFLICT (product_id, location_id, batch_no)
            DO UPDATE SET quantity = invex.product_batches.quantity + EXCLUDED.quantity
            WHERE invex.product_batches.is_deleted = FALSE
            RETURNING id INTO v_hit;
            IF v_hit IS NOT NULL THEN
                v_moved := v_moved + v_take;
            END IF;
        END IF;
    END LOOP;
    RETURN v_moved;
END;
$$;

-- Keep a product's batches at one location in step with a stock change there. p_op is 'add' or 'remove'.
-- p_batch_id names a preferred batch; it is ignored unless it belongs to this product at this location.
-- An untracked product (track_expiry false) only moves the named batch; with none, nothing happens.
CREATE OR REPLACE FUNCTION invex.fn_sync_batches(
    p_op          TEXT,
    p_product_id  INTEGER,
    p_location_id INTEGER,
    p_qty         INTEGER,
    p_batch_id    INTEGER DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql AS $$
DECLARE
    v_batch_no TEXT;
    v_tracked  BOOLEAN;
BEGIN
    IF p_qty IS NULL OR p_qty <= 0 THEN
        RETURN;
    END IF;
    SELECT b.batch_no INTO v_batch_no
      FROM invex.product_batches b
     WHERE b.id = p_batch_id AND b.product_id = p_product_id AND b.location_id = p_location_id;
    SELECT p.track_expiry INTO v_tracked FROM invex.products p WHERE p.id = p_product_id;
    v_tracked := COALESCE(v_tracked, FALSE);
    IF NOT v_tracked AND v_batch_no IS NULL THEN
        RETURN;
    END IF;

    IF p_op = 'add' THEN
        PERFORM invex.fn_batches_add(p_product_id, p_location_id, p_qty, v_batch_no, v_tracked);
    ELSIF p_op = 'remove' THEN
        PERFORM invex.fn_batches_take(p_product_id, p_location_id, p_qty, v_batch_no, v_tracked);
    ELSE
        RAISE EXCEPTION 'Unknown batch operation: %.', p_op;
    END IF;
END;
$$;

-- Move batches with a transfer from p_from to p_to. p_batch_id names a batch at p_from. Whatever the source batches
-- could not cover goes by the add rule. p_reverse undoes an earlier transfer (the batches come back from p_to).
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
    v_batch_no TEXT;
    v_tracked  BOOLEAN;
    v_source   INTEGER := CASE WHEN p_reverse THEN p_to_location_id ELSE p_from_location_id END;
    v_dest     INTEGER := CASE WHEN p_reverse THEN p_from_location_id ELSE p_to_location_id END;
    v_moved    INTEGER;
BEGIN
    IF p_qty IS NULL OR p_qty <= 0 THEN
        RETURN;
    END IF;
    SELECT b.batch_no INTO v_batch_no
      FROM invex.product_batches b
     WHERE b.id = p_batch_id AND b.product_id = p_product_id AND b.location_id = p_from_location_id;
    SELECT p.track_expiry INTO v_tracked FROM invex.products p WHERE p.id = p_product_id;
    v_tracked := COALESCE(v_tracked, FALSE);
    IF NOT v_tracked AND v_batch_no IS NULL THEN
        RETURN;
    END IF;

    v_moved := invex.fn_batches_take(p_product_id, v_source, p_qty, v_batch_no, v_tracked, v_dest);
    IF v_tracked AND p_qty > v_moved THEN
        PERFORM invex.fn_batches_add(p_product_id, v_dest, p_qty - v_moved, NULL, v_tracked);
    END IF;
END;
$$;

-- ---------------------------------------------------------------- stock-out check

-- Locks the product's stock row at the location and returns what is on hand (0 when there is no row).
-- The caller refuses when that is less than p_quantity; the lock holds until its transaction ends, so two
-- stock-outs of the same product cannot both pass.
CREATE OR REPLACE FUNCTION invex.fn_validate_stock_out(
    p_product_id  INTEGER,
    p_location_id INTEGER,
    p_quantity    INTEGER
)
RETURNS INTEGER
LANGUAGE plpgsql AS $$
DECLARE
    v_available INTEGER;
BEGIN
    IF p_quantity IS NULL OR p_quantity <= 0 THEN
        RAISE EXCEPTION 'Quantity must be greater than 0.';
    END IF;
    SELECT ps.quantity INTO v_available
      FROM invex.product_stock ps
     WHERE ps.product_id = p_product_id AND ps.location_id = p_location_id
       FOR UPDATE;
    RETURN COALESCE(v_available, 0);
END;
$$;

-- New functions are executable by PUBLIC by default. These change stock or lock rows: only the app's login (their
-- owner) calls them, so the read-only invex_ask_reader and Supabase's API roles cannot.
REVOKE EXECUTE ON FUNCTION
    invex.fn_batches_add(INTEGER, INTEGER, INTEGER, TEXT, BOOLEAN),
    invex.fn_batches_take(INTEGER, INTEGER, INTEGER, TEXT, BOOLEAN, INTEGER),
    invex.fn_sync_batches(TEXT, INTEGER, INTEGER, INTEGER, INTEGER),
    invex.fn_move_batches(INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, BOOLEAN),
    invex.fn_validate_stock_out(INTEGER, INTEGER, INTEGER)
FROM PUBLIC;

-- Supabase's API roles too, by name (as 010 does), in case default privileges on invex ever grant them.
DO $$
DECLARE
  api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION
        invex.fn_batches_add(integer, integer, integer, text, boolean),
        invex.fn_batches_take(integer, integer, integer, text, boolean, integer),
        invex.fn_sync_batches(text, integer, integer, integer, integer),
        invex.fn_move_batches(integer, integer, integer, integer, integer, boolean),
        invex.fn_validate_stock_out(integer, integer, integer)
      FROM %I', api_role);
  END LOOP;
END $$;

-- ---------------------------------------------------------------- the five procedures
-- None of them commits: the caller opens the transaction, so a RAISE undoes everything the procedure did.
-- Each one records p_user_id as the author of its audit rows (app.user_id, read by fn_audit_row).

CREATE OR REPLACE PROCEDURE invex.sp_transfer_stock(
    p_product_id        INTEGER,
    p_from_location_id  INTEGER,
    p_to_location_id    INTEGER,
    p_quantity          INTEGER,
    p_batch_id          INTEGER,
    p_user_id           INTEGER,
    p_notes             TEXT,
    INOUT p_transfer_id INTEGER DEFAULT NULL
)
LANGUAGE plpgsql AS $$
DECLARE
    v_available INTEGER;
    v_batch     invex.product_batches%ROWTYPE;
BEGIN
    PERFORM set_config('app.user_id', p_user_id::TEXT, true);

    IF p_quantity IS NULL OR p_quantity <= 0 THEN
        RAISE EXCEPTION 'Quantity must be greater than 0.';
    END IF;
    IF p_from_location_id = p_to_location_id THEN
        RAISE EXCEPTION 'Source and destination locations must be different.';
    END IF;

    v_available := invex.fn_validate_stock_out(p_product_id, p_from_location_id, p_quantity);
    IF v_available < p_quantity THEN
        RAISE EXCEPTION 'Insufficient stock at source location. Available: %, requested: %.', v_available, p_quantity;
    END IF;

    IF p_batch_id IS NOT NULL THEN
        SELECT * INTO v_batch
          FROM invex.product_batches
         WHERE id = p_batch_id AND product_id = p_product_id
           AND location_id = p_from_location_id AND is_deleted = FALSE
           FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Batch not found at source location.' USING ERRCODE = 'P0002';
        END IF;
        IF v_batch.quantity < p_quantity THEN
            RAISE EXCEPTION 'Insufficient stock in batch %.', v_batch.batch_no;
        END IF;
    END IF;

    UPDATE invex.product_stock
       SET quantity = quantity - p_quantity, last_updated = CURRENT_TIMESTAMP
     WHERE product_id = p_product_id AND location_id = p_from_location_id;

    INSERT INTO invex.product_stock (product_id, location_id, quantity)
    VALUES (p_product_id, p_to_location_id, p_quantity)
    ON CONFLICT (product_id, location_id)
    DO UPDATE SET quantity = invex.product_stock.quantity + EXCLUDED.quantity,
                  last_updated = CURRENT_TIMESTAMP;

    PERFORM invex.fn_move_batches(p_product_id, p_from_location_id, p_to_location_id, p_quantity, p_batch_id);

    INSERT INTO invex.location_transfer_logs
        (from_location_id, to_location_id, product_id, batch_id, quantity, transferred_by, notes)
    VALUES (p_from_location_id, p_to_location_id, p_product_id, p_batch_id, p_quantity, p_user_id, p_notes)
    RETURNING id INTO p_transfer_id;
END;
$$;

-- The adjustment row goes in first, so a reason-code trigger can refuse it before stock moves.
CREATE OR REPLACE PROCEDURE invex.sp_adjust_stock(
    p_product_id          INTEGER,
    p_location_id         INTEGER,
    p_adjustment_type     TEXT,
    p_quantity            INTEGER,
    p_reason_code_id      INTEGER,
    p_user_id             INTEGER,
    p_notes               TEXT,
    p_batch_id            INTEGER,
    p_to_location_id      INTEGER,
    INOUT p_adjustment_id INTEGER DEFAULT NULL
)
LANGUAGE plpgsql AS $$
DECLARE
    v_available INTEGER;
BEGIN
    PERFORM set_config('app.user_id', p_user_id::TEXT, true);

    IF p_adjustment_type = 'TRANSFER' AND p_to_location_id IS NULL THEN
        RAISE EXCEPTION 'A transfer needs a destination location.';
    END IF;

    INSERT INTO invex.stock_adjustments
        (product_id, location_id, to_location_id, batch_id, adjustment_type, quantity_change, reason_code_id, notes, user_id)
    VALUES (p_product_id, p_location_id, p_to_location_id, p_batch_id, p_adjustment_type, p_quantity,
            p_reason_code_id, p_notes, p_user_id)
    RETURNING id INTO p_adjustment_id;

    IF p_adjustment_type = 'INCREASE' THEN
        INSERT INTO invex.product_stock (product_id, location_id, quantity)
        VALUES (p_product_id, p_location_id, p_quantity)
        ON CONFLICT (product_id, location_id)
        DO UPDATE SET quantity = invex.product_stock.quantity + EXCLUDED.quantity,
                      last_updated = CURRENT_TIMESTAMP;
        PERFORM invex.fn_sync_batches('add', p_product_id, p_location_id, p_quantity, p_batch_id);
        RETURN;
    END IF;

    v_available := invex.fn_validate_stock_out(p_product_id, p_location_id, p_quantity);
    IF v_available < p_quantity THEN
        RAISE EXCEPTION 'Insufficient stock at location. Available: %, requested: %.', v_available, p_quantity;
    END IF;

    UPDATE invex.product_stock
       SET quantity = quantity - p_quantity, last_updated = CURRENT_TIMESTAMP
     WHERE product_id = p_product_id AND location_id = p_location_id;

    IF p_adjustment_type = 'TRANSFER' THEN
        INSERT INTO invex.product_stock (product_id, location_id, quantity)
        VALUES (p_product_id, p_to_location_id, p_quantity)
        ON CONFLICT (product_id, location_id)
        DO UPDATE SET quantity = invex.product_stock.quantity + EXCLUDED.quantity,
                      last_updated = CURRENT_TIMESTAMP;
        PERFORM invex.fn_move_batches(p_product_id, p_location_id, p_to_location_id, p_quantity, p_batch_id);
    ELSE
        PERFORM invex.fn_sync_batches('remove', p_product_id, p_location_id, p_quantity, p_batch_id);
    END IF;
END;
$$;

-- trg_products_soft_delete stamps deleted_at. Like the app's delete, it does not look at stock on hand.
CREATE OR REPLACE PROCEDURE invex.sp_soft_delete_product(
    p_product_id INTEGER,
    p_user_id    INTEGER
)
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM set_config('app.user_id', p_user_id::TEXT, true);

    PERFORM 1 FROM invex.products WHERE id = p_product_id AND is_deleted = FALSE FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Product not found.' USING ERRCODE = 'P0002';
    END IF;

    UPDATE invex.products SET is_deleted = TRUE WHERE id = p_product_id;
END;
$$;

-- p_items: [{"product_id":1,"quantity":2,"unit_price":10,"batch_no":"LOT-1","expiry_date":"2027-01-31"}, ...];
-- batch_no and expiry_date are optional and only used together. The batch row is created at 0 (or its expiry
-- updated); the batch sync then adds the delivered quantity to it.
CREATE OR REPLACE PROCEDURE invex.sp_process_stock_in(
    p_destination_location_id INTEGER,
    p_supplier_id             INTEGER,
    p_reference_no            TEXT,
    p_notes                   TEXT,
    p_items                   JSONB,
    p_user_id                 INTEGER,
    INOUT p_order_id          INTEGER DEFAULT NULL
)
LANGUAGE plpgsql AS $$
DECLARE
    v_item     RECORD;
    v_batch_id INTEGER;
BEGIN
    PERFORM set_config('app.user_id', p_user_id::TEXT, true);

    IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
        RAISE EXCEPTION 'An order needs at least one item.';
    END IF;

    INSERT INTO invex.orders (order_type, destination_location_id, supplier_id, user_id, reference_no, notes)
    VALUES ('IN', p_destination_location_id, p_supplier_id, p_user_id, p_reference_no, p_notes)
    RETURNING id INTO p_order_id;

    FOR v_item IN
        SELECT * FROM jsonb_to_recordset(p_items)
            AS x(product_id INTEGER, quantity INTEGER, unit_price NUMERIC, batch_no TEXT, expiry_date DATE)
    LOOP
        v_batch_id := NULL;
        IF v_item.batch_no IS NOT NULL AND v_item.expiry_date IS NOT NULL THEN
            INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
            VALUES (v_item.product_id, p_destination_location_id, v_item.batch_no, 0, v_item.expiry_date)
            ON CONFLICT (product_id, location_id, batch_no)
            DO UPDATE SET expiry_date = EXCLUDED.expiry_date
            RETURNING id INTO v_batch_id;
        END IF;

        INSERT INTO invex.order_items (order_id, product_id, batch_id, quantity, unit_price)
        VALUES (p_order_id, v_item.product_id, v_batch_id, v_item.quantity, v_item.unit_price);

        INSERT INTO invex.product_stock (product_id, location_id, quantity)
        VALUES (v_item.product_id, p_destination_location_id, v_item.quantity)
        ON CONFLICT (product_id, location_id)
        DO UPDATE SET quantity = invex.product_stock.quantity + EXCLUDED.quantity,
                      last_updated = CURRENT_TIMESTAMP;

        PERFORM invex.fn_sync_batches('add', v_item.product_id, p_destination_location_id, v_item.quantity, v_batch_id);
    END LOOP;
END;
$$;

-- p_items: [{"product_id":1,"quantity":2,"unit_price":10}, ...]. Batches go first-expiring-first.
CREATE OR REPLACE PROCEDURE invex.sp_process_stock_out(
    p_source_location_id INTEGER,
    p_reference_no       TEXT,
    p_notes              TEXT,
    p_items              JSONB,
    p_user_id            INTEGER,
    INOUT p_order_id     INTEGER DEFAULT NULL
)
LANGUAGE plpgsql AS $$
DECLARE
    v_item      RECORD;
    v_available INTEGER;
BEGIN
    PERFORM set_config('app.user_id', p_user_id::TEXT, true);

    IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
        RAISE EXCEPTION 'An order needs at least one item.';
    END IF;

    INSERT INTO invex.orders (order_type, source_location_id, user_id, reference_no, notes)
    VALUES ('OUT', p_source_location_id, p_user_id, p_reference_no, p_notes)
    RETURNING id INTO p_order_id;

    FOR v_item IN
        SELECT * FROM jsonb_to_recordset(p_items) AS x(product_id INTEGER, quantity INTEGER, unit_price NUMERIC)
    LOOP
        INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price)
        VALUES (p_order_id, v_item.product_id, v_item.quantity, v_item.unit_price);

        v_available := invex.fn_validate_stock_out(v_item.product_id, p_source_location_id, v_item.quantity);
        IF v_available < v_item.quantity THEN
            RAISE EXCEPTION 'Insufficient stock for product %. Available: %, requested: %.',
                v_item.product_id, v_available, v_item.quantity;
        END IF;

        UPDATE invex.product_stock
           SET quantity = quantity - v_item.quantity, last_updated = CURRENT_TIMESTAMP
         WHERE product_id = v_item.product_id AND location_id = p_source_location_id;

        PERFORM invex.fn_sync_batches('remove', v_item.product_id, p_source_location_id, v_item.quantity, NULL);
    END LOOP;
END;
$$;
