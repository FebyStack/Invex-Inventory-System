-- 024 (sync): records that come late, PINs and hand-overs.
-- One transaction, giving up after 5s of waiting for a lock (see 005). Idempotent. Run it BEFORE deploying the code that uses it.
-- Tests: database/tests/heldItems.test.js, migration024sync.test.js (pnpm test).

BEGIN;
SET LOCAL lock_timeout = '5s';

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

COMMIT;
