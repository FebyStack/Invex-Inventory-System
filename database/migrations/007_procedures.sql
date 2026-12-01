-- 007: the five stock procedures. None of them commits: the caller (callProcedure.js) opens the transaction,
-- so a RAISE anywhere undoes everything the procedure did. Tests: database/tests/procedures.test.js (npm test).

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

    SELECT quantity INTO v_available
      FROM invex.product_stock
     WHERE product_id = p_product_id AND location_id = p_from_location_id
       FOR UPDATE;

    IF v_available IS NULL OR v_available < p_quantity THEN
        RAISE EXCEPTION 'Insufficient stock at source location. Available: %, requested: %.',
            COALESCE(v_available, 0), p_quantity;
    END IF;

    UPDATE invex.product_stock
       SET quantity = quantity - p_quantity, last_updated = CURRENT_TIMESTAMP
     WHERE product_id = p_product_id AND location_id = p_from_location_id;

    INSERT INTO invex.product_stock (product_id, location_id, quantity)
    VALUES (p_product_id, p_to_location_id, p_quantity)
    ON CONFLICT (product_id, location_id)
    DO UPDATE SET quantity = invex.product_stock.quantity + EXCLUDED.quantity,
                  last_updated = CURRENT_TIMESTAMP;

    IF p_batch_id IS NOT NULL THEN
        SELECT * INTO v_batch
          FROM invex.product_batches
         WHERE id = p_batch_id AND product_id = p_product_id
           AND location_id = p_from_location_id AND is_deleted = FALSE
           FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Batch not found at source location.';
        END IF;
        IF v_batch.quantity < p_quantity THEN
            RAISE EXCEPTION 'Insufficient stock in batch %.', v_batch.batch_no;
        END IF;

        UPDATE invex.product_batches SET quantity = quantity - p_quantity WHERE id = p_batch_id;

        INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
        VALUES (p_product_id, p_to_location_id, v_batch.batch_no, p_quantity, v_batch.expiry_date)
        ON CONFLICT (product_id, location_id, batch_no)
        DO UPDATE SET quantity = invex.product_batches.quantity + EXCLUDED.quantity;
    END IF;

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
    ELSE
        SELECT quantity INTO v_available
          FROM invex.product_stock
         WHERE product_id = p_product_id AND location_id = p_location_id
           FOR UPDATE;
        IF v_available IS NULL OR v_available < p_quantity THEN
            RAISE EXCEPTION 'Insufficient stock at location. Available: %, requested: %.',
                COALESCE(v_available, 0), p_quantity;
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
        END IF;
    END IF;
END;
$$;

-- trg_products_soft_delete stamps deleted_at.
CREATE OR REPLACE PROCEDURE invex.sp_soft_delete_product(
    p_product_id INTEGER,
    p_user_id    INTEGER
)
LANGUAGE plpgsql AS $$
DECLARE
    v_on_hand INTEGER;
BEGIN
    PERFORM set_config('app.user_id', p_user_id::TEXT, true);

    PERFORM 1 FROM invex.products WHERE id = p_product_id AND is_deleted = FALSE FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Product not found.';
    END IF;

    SELECT COALESCE(SUM(quantity), 0) INTO v_on_hand
      FROM invex.product_stock WHERE product_id = p_product_id;
    IF v_on_hand > 0 THEN
        RAISE EXCEPTION 'Product still has % in stock; move or remove it first.', v_on_hand;
    END IF;

    UPDATE invex.products SET is_deleted = TRUE WHERE id = p_product_id;
END;
$$;

-- p_items: [{"product_id":1,"quantity":2,"unit_price":10,"batch_no":"LOT-1","expiry_date":"2027-01-31"}, ...];
-- batch_no and expiry_date are optional and only used together.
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
            -- Same as orderModel.createBatch: a repeat delivery of a batch tops it up.
            INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
            VALUES (v_item.product_id, p_destination_location_id, v_item.batch_no, v_item.quantity, v_item.expiry_date)
            ON CONFLICT (product_id, location_id, batch_no)
            DO UPDATE SET quantity = invex.product_batches.quantity + EXCLUDED.quantity,
                          expiry_date = EXCLUDED.expiry_date
            RETURNING id INTO v_batch_id;
        END IF;

        INSERT INTO invex.order_items (order_id, product_id, batch_id, quantity, unit_price)
        VALUES (p_order_id, v_item.product_id, v_batch_id, v_item.quantity, v_item.unit_price);

        INSERT INTO invex.product_stock (product_id, location_id, quantity)
        VALUES (v_item.product_id, p_destination_location_id, v_item.quantity)
        ON CONFLICT (product_id, location_id)
        DO UPDATE SET quantity = invex.product_stock.quantity + EXCLUDED.quantity,
                      last_updated = CURRENT_TIMESTAMP;
    END LOOP;
END;
$$;

-- p_items: [{"product_id":1,"quantity":2,"unit_price":10}, ...].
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
    v_item RECORD;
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

        -- TODO when 006_functions is on main: check invex.fn_validate_stock_out(...) before this line.
        UPDATE invex.product_stock
           SET quantity = quantity - v_item.quantity, last_updated = CURRENT_TIMESTAMP
         WHERE product_id = v_item.product_id AND location_id = p_source_location_id
           AND quantity >= v_item.quantity;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Insufficient stock for product %. Available: %, requested: %.',
                v_item.product_id,
                COALESCE((SELECT quantity FROM invex.product_stock
                           WHERE product_id = v_item.product_id AND location_id = p_source_location_id), 0),
                v_item.quantity;
        END IF;
    END LOOP;
END;
$$;
