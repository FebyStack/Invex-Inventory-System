-- 020: records made on a device, also without a connection, and the list of things an admin has to look at.
--   1. submissions.result: the first answer to a device record (POST /api/sync), given again when the record is sent
--      again. A device record is saved once whoever sends it: its key is unique across people.
--   2. orders: made_at (when it was done; created_at stays when it was saved), reason (stock out), saved_offline.
--      order_items.short_quantity: pieces someone took that Invex did not have. A line may now hold only those.
--   3. sessions: when a device last synced, and how many records it still held.
--   4. invex.stock_reviews: one row per thing to look at. Kinds and states are in backend/models/reviewModel.js.
--      trg_order_items_check_refs: a record that comes late may name a product that was deleted since.
--   5. sp_process_stock_in and sp_process_stock_out go: stock in and out is saved from device records, by lot
--      (backend/services/records). fn_calculate_order_total goes too: the list of records shows no money.
--      Running 015 or 016 again brings them back, unused.
-- One transaction, giving up after 5s of waiting for a lock (see 005). Idempotent.
-- Run it together with deploying the code that uses it: the older code calls all three.
-- Tests: database/tests/migration020.test.js, sync.test.js, reviews.test.js, heldItems.test.js (pnpm test).

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------- device records

ALTER TABLE invex.submissions ADD COLUMN IF NOT EXISTS result JSONB;
CREATE UNIQUE INDEX IF NOT EXISTS submissions_device_key ON invex.submissions (key) WHERE result IS NOT NULL;

ALTER TABLE invex.sessions
    ADD COLUMN IF NOT EXISTS last_sync_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS waiting      INTEGER;

-- ---------------------------------------------------------------- stock in and stock out

ALTER TABLE invex.orders
    ADD COLUMN IF NOT EXISTS made_at       TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS reason        VARCHAR(20),
    ADD COLUMN IF NOT EXISTS saved_offline BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE invex.order_items ADD COLUMN IF NOT EXISTS short_quantity INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invex.order_items DROP CONSTRAINT IF EXISTS order_items_quantity_check;
ALTER TABLE invex.order_items ADD CONSTRAINT order_items_quantity_check
    CHECK (quantity >= 0 AND short_quantity >= 0 AND quantity + short_quantity > 0);

DROP PROCEDURE IF EXISTS invex.sp_process_stock_in(INTEGER, INTEGER, TEXT, TEXT, JSONB, INTEGER, INTEGER);
DROP PROCEDURE IF EXISTS invex.sp_process_stock_out(INTEGER, TEXT, TEXT, JSONB, INTEGER, INTEGER);
DROP FUNCTION IF EXISTS invex.fn_calculate_order_total(INTEGER);

-- ---------------------------------------------------------------- reviews

-- submission_id is the device record's id (submissions.key). A held record's site may not exist, so it can be empty.
CREATE TABLE IF NOT EXISTS invex.stock_reviews (
    id            SERIAL       PRIMARY KEY,
    kind          VARCHAR(30)  NOT NULL,
    status        VARCHAR(20)  NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'refused', 'checked')),
    location_id   INTEGER      REFERENCES invex.locations(id),
    product_id    INTEGER      REFERENCES invex.products(id),
    batch_id      INTEGER      REFERENCES invex.product_batches(id),
    order_id      INTEGER      REFERENCES invex.orders(id),
    submission_id VARCHAR(64),
    quantity      INTEGER      CHECK (quantity > 0),
    reason        VARCHAR(50),
    note          TEXT,
    user_id       INTEGER      NOT NULL REFERENCES invex.users(id), -- who made the record
    made_at       TIMESTAMPTZ,
    details       JSONB        NOT NULL DEFAULT '{}',
    decided_by    INTEGER      REFERENCES invex.users(id),
    decided_at    TIMESTAMPTZ,
    decision_note TEXT,
    adjustment_id INTEGER      REFERENCES invex.stock_adjustments(id),
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
    CONSTRAINT stock_reviews_decided_check CHECK ((status = 'waiting') = (decided_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_stock_reviews_waiting ON invex.stock_reviews (location_id, product_id) WHERE status = 'waiting';
CREATE INDEX IF NOT EXISTS idx_stock_reviews_user ON invex.stock_reviews (user_id);

-- Later parts have longer versions of these two, 022 the first of them: this file run again leaves those alone.
DO $$
BEGIN
IF to_regclass('invex.devices') IS NOT NULL THEN RETURN; END IF;

ALTER TABLE invex.stock_reviews DROP CONSTRAINT IF EXISTS stock_reviews_kind_check;
ALTER TABLE invex.stock_reviews ADD CONSTRAINT stock_reviews_kind_check
    CHECK (kind IN ('short', 'expired_lot', 'lot_changed', 'clock', 'write_off', 'held'));

-- As in 005, without what the device sent (details.record): the trail is for reading, and that is anyone's text.
CREATE OR REPLACE FUNCTION invex.fn_audit_row()
RETURNS TRIGGER AS $fn$
DECLARE
    v_user INTEGER := NULLIF(current_setting('app.user_id', true), '')::INTEGER;
    v_old JSONB;
    v_new JSONB;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        v_old := (to_jsonb(OLD) - 'password' - 'pin_hash') #- '{details,record}';
    END IF;

    IF TG_OP <> 'DELETE' THEN
        v_new := (to_jsonb(NEW) - 'password' - 'pin_hash') #- '{details,record}';
    END IF;

    INSERT INTO invex.audit_logs (table_name, record_id, action, old_data, new_data, changed_by)
    VALUES (TG_TABLE_NAME, COALESCE((v_new ->> 'id')::INTEGER, (v_old ->> 'id')::INTEGER), TG_OP, v_old, v_new, v_user);

    RETURN NULL;
END;
$fn$ LANGUAGE plpgsql;
END $$;

DROP TRIGGER IF EXISTS trg_audit_stock_reviews ON invex.stock_reviews;
CREATE TRIGGER trg_audit_stock_reviews
AFTER INSERT OR UPDATE OR DELETE ON invex.stock_reviews
FOR EACH ROW EXECUTE FUNCTION invex.fn_audit_row();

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

REVOKE ALL ON invex.stock_reviews FROM PUBLIC;

-- Supabase's API roles too, by name (as 010 does), in case default privileges on invex ever grant them.
DO $$
DECLARE
  api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    EXECUTE format('REVOKE ALL ON invex.stock_reviews FROM %I', api_role);
    EXECUTE format('REVOKE ALL ON SEQUENCE invex.stock_reviews_id_seq FROM %I', api_role);
  END LOOP;
END $$;

COMMIT;
