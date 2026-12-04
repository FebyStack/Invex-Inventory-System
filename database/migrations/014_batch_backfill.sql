-- 014: batch quantities catch up with stock, once.
-- From this change every stock movement keeps a tracked product's batches in step with its stock
-- (backend/src/models/stockModel.js syncBatches). Before it, batches were only touched by IN orders with a batch_no
-- and batch transfers, so most sit at 0. This backfill closes the gap for each tracked, non-deleted product at each
-- location where SUM(non-deleted batch quantity) <> product_stock.quantity:
--   stock above the batches → add the difference to the INIT batch there, else the earliest-expiring batch there,
--                              else a new INIT-<location sku or sku> with the product's earliest INIT expiry, else leave;
--   stock below the batches → take the difference off first-expiring-first, never below 0.
-- Idempotent: a second run finds no drift and changes nothing. invex.vw_batch_drift lists what is still out of step
-- (tracked products with no expiry anywhere stay unbatched).

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE VIEW invex.vw_batch_drift AS
SELECT p.id          AS product_id,
       p.name        AS product,
       l.id          AS location_id,
       l.name        AS location,
       ps.quantity   AS stock,
       COALESCE(b.total, 0)::INTEGER AS batch_total
  FROM invex.product_stock ps
  JOIN invex.products p  ON p.id = ps.product_id
  JOIN invex.locations l ON l.id = ps.location_id
  LEFT JOIN (SELECT product_id, location_id, SUM(quantity) AS total
               FROM invex.product_batches
              WHERE is_deleted = FALSE
              GROUP BY product_id, location_id) b
         ON b.product_id = ps.product_id AND b.location_id = ps.location_id
 WHERE p.track_expiry = TRUE
   AND p.is_deleted = FALSE
   AND ps.quantity <> COALESCE(b.total, 0);

DO $$
DECLARE
    r       RECORD;
    b       RECORD;
    v_id    INTEGER;
    v_left  INTEGER;
    v_take  INTEGER;
BEGIN
    FOR r IN
        SELECT ps.product_id, ps.location_id, COALESCE(ps.location_sku, p.sku) AS sku,
               ps.quantity - COALESCE((SELECT SUM(pb.quantity) FROM invex.product_batches pb
                                        WHERE pb.product_id = ps.product_id AND pb.location_id = ps.location_id
                                          AND pb.is_deleted = FALSE), 0) AS diff
          FROM invex.product_stock ps
          JOIN invex.products p ON p.id = ps.product_id
         WHERE p.track_expiry = TRUE AND p.is_deleted = FALSE
           AND ps.quantity <> COALESCE((SELECT SUM(pb.quantity) FROM invex.product_batches pb
                                         WHERE pb.product_id = ps.product_id AND pb.location_id = ps.location_id
                                           AND pb.is_deleted = FALSE), 0)
         ORDER BY ps.product_id, ps.location_id
           FOR UPDATE OF ps
    LOOP
        IF r.diff > 0 THEN
            SELECT id INTO v_id
              FROM invex.product_batches
             WHERE product_id = r.product_id AND location_id = r.location_id AND is_deleted = FALSE
             ORDER BY (batch_no LIKE 'INIT-%') DESC, expiry_date, id
             LIMIT 1;
            IF v_id IS NULL THEN
                INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
                SELECT r.product_id, r.location_id, 'INIT-' || r.sku, 0, MIN(expiry_date)
                  FROM invex.product_batches
                 WHERE product_id = r.product_id AND batch_no LIKE 'INIT-%' AND is_deleted = FALSE
                HAVING MIN(expiry_date) IS NOT NULL
                ON CONFLICT (product_id, location_id, batch_no) DO NOTHING
                RETURNING id INTO v_id;
            END IF;
            IF v_id IS NOT NULL THEN
                UPDATE invex.product_batches SET quantity = quantity + r.diff WHERE id = v_id;
            END IF;
        ELSE
            v_left := -r.diff;
            FOR b IN
                SELECT id, quantity
                  FROM invex.product_batches
                 WHERE product_id = r.product_id AND location_id = r.location_id
                   AND is_deleted = FALSE AND quantity > 0
                 ORDER BY expiry_date, id
                   FOR UPDATE
            LOOP
                EXIT WHEN v_left = 0;
                v_take := LEAST(v_left, b.quantity);
                UPDATE invex.product_batches SET quantity = quantity - v_take WHERE id = b.id;
                v_left := v_left - v_take;
            END LOOP;
        END IF;
    END LOOP;
END $$;

-- anon / authenticated exist on Supabase, not on a local database.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        REVOKE ALL ON invex.vw_batch_drift FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        REVOKE ALL ON invex.vw_batch_drift FROM authenticated;
    END IF;
END $$;

COMMIT;
