-- 024 (people): a deleted site stays empty.
--   trg_site_open: whatever brings pieces, a person, a shared device or an open order to a site holds that site until its
--   transaction ends, and is refused (SITE1) when the site was deleted. Deleting a site holds the same row, so of two at the
--   same moment one waits for the other, whichever code they come from. Taking pieces out is never refused. Records that wait
--   for an admin are not refused either, so none is lost; their foreign key holds the site.
-- One transaction, giving up after 5s of waiting for a lock (see 005). Idempotent. Changes no rows.
-- The older code works with it too. Run it before deploying the code that uses it.
-- Tests: database/tests/sites.test.js (pnpm test).

BEGIN;
SET LOCAL lock_timeout = '5s';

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

COMMIT;
