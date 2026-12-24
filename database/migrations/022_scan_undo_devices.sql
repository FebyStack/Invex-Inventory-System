-- 022: undo, shared devices and PINs.
--   1. invex.devices: an iPad several people use. A session belongs to a person or to a device, exactly one of them;
--      so does a submission (its key was unique per person, now per person or per device).
--   2. users: a hashed 4-digit PIN, the wrong tries in a row, and until when the PIN is locked.
--   3. orders and stock_adjustments: on which device, and who undid it, when and why. Undoing also sets is_deleted, so
--      reports and the forecast leave it out. stock_adjustments.lots: what the change did to each lot
--      ([{batch_id, quantity}], quantity with its sign), written by sp_adjust_stock, so undoing puts exactly that back.
--      NULL on older rows: nobody noted it.
--   4. stock_reviews: on which device, the kinds `person` and `no_barcode`, the state `undone`. A record made on a shared
--      device by someone who was not confirmed has a device and no person: there user_id is empty.
--   5. The audit trail and the activity log name the device too. Counting wrong PINs is not a change to look back at.
-- One transaction, giving up after 5s of waiting for a lock (see 005). Idempotent.
-- Run it together with deploying the code that uses it: the older code does not know sessions without a person.
-- Tests: database/tests/migration022.test.js, devices.test.js, undo.test.js (pnpm test).

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------- devices

CREATE TABLE IF NOT EXISTS invex.devices (
    id           SERIAL      PRIMARY KEY,
    name         VARCHAR(60) NOT NULL,
    location_id  INTEGER     NOT NULL REFERENCES invex.locations(id),
    created_by   INTEGER     NOT NULL REFERENCES invex.users(id),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at   TIMESTAMPTZ
);
REVOKE ALL ON invex.devices FROM PUBLIC;

ALTER TABLE invex.sessions
    ALTER COLUMN user_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS device_id INTEGER REFERENCES invex.devices(id),
    DROP CONSTRAINT IF EXISTS sessions_owner_check,
    ADD CONSTRAINT sessions_owner_check CHECK (num_nonnulls(user_id, device_id) = 1);

ALTER TABLE invex.submissions
    DROP CONSTRAINT IF EXISTS submissions_pkey,
    ALTER COLUMN user_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS device_id INTEGER REFERENCES invex.devices(id),
    ADD COLUMN IF NOT EXISTS id BIGINT GENERATED ALWAYS AS IDENTITY CONSTRAINT submissions_id_pkey PRIMARY KEY,
    DROP CONSTRAINT IF EXISTS submissions_owner_check,
    ADD CONSTRAINT submissions_owner_check CHECK (num_nonnulls(user_id, device_id) = 1);
CREATE UNIQUE INDEX IF NOT EXISTS submissions_by_user ON invex.submissions (user_id, key);
CREATE UNIQUE INDEX IF NOT EXISTS submissions_by_device ON invex.submissions (device_id, key);

-- ---------------------------------------------------------------- PINs

ALTER TABLE invex.users
    ADD COLUMN IF NOT EXISTS pin_hash         VARCHAR(100),
    ADD COLUMN IF NOT EXISTS pin_failed       SMALLINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS pin_locked_until TIMESTAMPTZ;

-- ---------------------------------------------------------------- undo

ALTER TABLE invex.orders
    ALTER COLUMN user_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS device_id   INTEGER REFERENCES invex.devices(id),
    ADD COLUMN IF NOT EXISTS undone_at   TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS undone_by   INTEGER REFERENCES invex.users(id),
    ADD COLUMN IF NOT EXISTS undo_reason VARCHAR(500),
    DROP CONSTRAINT IF EXISTS orders_owner_check,
    ADD CONSTRAINT orders_owner_check CHECK (num_nonnulls(user_id, device_id) > 0);

ALTER TABLE invex.stock_adjustments
    ADD COLUMN IF NOT EXISTS device_id   INTEGER REFERENCES invex.devices(id),
    ADD COLUMN IF NOT EXISTS lots        JSONB,
    ADD COLUMN IF NOT EXISTS undone_at   TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS undone_by   INTEGER REFERENCES invex.users(id),
    ADD COLUMN IF NOT EXISTS undo_reason VARCHAR(500);

-- These refuse a deleted product or person when a line is written. Undoing changes neither, so it is not in their way.
CREATE OR REPLACE TRIGGER trg_orders_refs BEFORE INSERT OR UPDATE OF supplier_id, user_id ON invex.orders
    FOR EACH ROW EXECUTE FUNCTION invex.trg_orders_check_refs();
CREATE INDEX IF NOT EXISTS idx_order_items_order ON invex.order_items (order_id);

-- As in 015, and notes what the change did to each lot. The row goes in last, once that is known; a refusal at any point
-- undoes everything before it.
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
    v_before    JSONB;
    v_lots      JSONB;
BEGIN
    PERFORM set_config('app.user_id', p_user_id::TEXT, true);

    IF p_adjustment_type IS NULL OR p_adjustment_type NOT IN ('INCREASE', 'DECREASE', 'TRANSFER') THEN
        RAISE EXCEPTION 'Unknown adjustment type: %.', p_adjustment_type;
    END IF;
    IF p_adjustment_type = 'TRANSFER' AND p_to_location_id IS NULL THEN
        RAISE EXCEPTION 'A transfer needs a destination location.';
    END IF;

    SELECT COALESCE(jsonb_object_agg(b.id, b.quantity), '{}') INTO v_before
      FROM invex.product_batches b
     WHERE b.product_id = p_product_id AND b.location_id IN (p_location_id, p_to_location_id);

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
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object('batch_id', c.id, 'quantity', c.change) ORDER BY c.id), '[]') INTO v_lots
      FROM (SELECT b.id, b.quantity - COALESCE((v_before ->> b.id::TEXT)::INTEGER, 0) AS change
              FROM invex.product_batches b
             WHERE b.product_id = p_product_id AND b.location_id IN (p_location_id, p_to_location_id)) c
     WHERE c.change <> 0;

    INSERT INTO invex.stock_adjustments
        (product_id, location_id, to_location_id, batch_id, adjustment_type, quantity_change, reason_code_id, notes, user_id,
         device_id, lots)
    VALUES (p_product_id, p_location_id, p_to_location_id, p_batch_id, p_adjustment_type, p_quantity,
            p_reason_code_id, p_notes, p_user_id, NULLIF(current_setting('app.device_id', true), '')::INTEGER, v_lots)
    RETURNING id INTO p_adjustment_id;
END;
$$;

-- ---------------------------------------------------------------- reviews

ALTER TABLE invex.stock_reviews
    ALTER COLUMN user_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS device_id INTEGER REFERENCES invex.devices(id),
    DROP CONSTRAINT IF EXISTS stock_reviews_owner_check,
    ADD CONSTRAINT stock_reviews_owner_check CHECK (num_nonnulls(user_id, device_id) > 0),
    DROP CONSTRAINT IF EXISTS stock_reviews_status_check,
    ADD CONSTRAINT stock_reviews_status_check CHECK (status IN ('waiting', 'approved', 'refused', 'checked', 'undone')),
    DROP CONSTRAINT IF EXISTS stock_reviews_kind_check,
    ADD CONSTRAINT stock_reviews_kind_check
        CHECK (kind IN ('short', 'expired_lot', 'lot_changed', 'clock', 'write_off', 'held', 'person', 'no_barcode'));
CREATE INDEX IF NOT EXISTS idx_stock_reviews_submission ON invex.stock_reviews (submission_id);

-- ---------------------------------------------------------------- who and on which device

ALTER TABLE invex.activity_logs
    ALTER COLUMN user_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS device_id INTEGER REFERENCES invex.devices(id);

ALTER TABLE invex.audit_logs ADD COLUMN IF NOT EXISTS device_id INTEGER REFERENCES invex.devices(id);

-- As in 020, with the device, and never a PIN's hash.
CREATE OR REPLACE FUNCTION invex.fn_audit_row()
RETURNS TRIGGER AS $$
DECLARE
    v_user INTEGER := NULLIF(current_setting('app.user_id', true), '')::INTEGER;
    v_device INTEGER := NULLIF(current_setting('app.device_id', true), '')::INTEGER;
    v_old JSONB;
    v_new JSONB;
BEGIN
    IF TG_TABLE_NAME = 'users' AND TG_OP = 'UPDATE' THEN
        IF to_jsonb(OLD) - 'pin_failed' - 'pin_locked_until' = to_jsonb(NEW) - 'pin_failed' - 'pin_locked_until' THEN
            RETURN NULL;
        END IF;
    END IF;

    IF TG_OP <> 'INSERT' THEN
        v_old := (to_jsonb(OLD) - 'password' - 'pin_hash') #- '{details,record}';
    END IF;

    IF TG_OP <> 'DELETE' THEN
        v_new := (to_jsonb(NEW) - 'password' - 'pin_hash') #- '{details,record}';
    END IF;

    INSERT INTO invex.audit_logs (table_name, record_id, action, old_data, new_data, changed_by, device_id)
    VALUES (TG_TABLE_NAME, COALESCE((v_new ->> 'id')::INTEGER, (v_old ->> 'id')::INTEGER), TG_OP, v_old, v_new, v_user, v_device);

    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE VIEW invex.vw_audit_trail AS
SELECT
    al.id,
    al.changed_at,
    al.table_name,
    al.record_id,
    al.action,
    al.changed_by,
    COALESCE(u.full_name, u.username, d.name, 'System') AS changed_by_name,
    al.old_data,
    al.new_data,
    al.device_id,
    d.name AS device_name
FROM invex.audit_logs al
LEFT JOIN invex.users u ON al.changed_by = u.id
LEFT JOIN invex.devices d ON al.device_id = d.id;

-- Supabase's API roles too, by name (as 010 does), in case default privileges on invex ever grant them.
DO $$
DECLARE
  api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    EXECUTE format('REVOKE ALL ON invex.devices FROM %I', api_role);
    EXECUTE format('REVOKE ALL ON SEQUENCE invex.devices_id_seq FROM %I', api_role);
  END LOOP;
END $$;

-- Run again on a database that has later parts, this file puts older versions back: say which files have to follow.
DO $$
DECLARE
  later text;
BEGIN
  SELECT string_agg(file, ', ' ORDER BY file) INTO later
    FROM (VALUES ('023_restock_push_labels.sql', 'invex.restock_sends'), ('024_what_if_fixes.sql', 'invex.vw_usable_stock'), ('025_transfers.sql', 'invex.transfers'), ('026_counts.sql', 'invex.counts'), ('027_system_health.sql', 'invex.backup_runs'), ('028_count_between.sql', 'invex.idx_stock_reviews_write_offs')) AS f(file, makes) WHERE to_regclass(makes) IS NOT NULL;
  IF later IS NOT NULL THEN
    RAISE NOTICE 'Older versions are back. Run these again now, in this order: %', later;
  END IF;
END $$;

COMMIT;
