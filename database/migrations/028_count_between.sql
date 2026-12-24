-- 028: a count while a write-off waits.
--   Pieces that wait to be written off may be on the shelf or gone, so 026 took every number between the two as right. Then a count far
--   from both hid a difference. Now it is right only close to one of the two ends (up to 5 pieces and up to 10%, as SMALL in
--   backend/services/countService.js); else counts.expected is the nearer end, or the lower one when both are as near.
--   Counts that were right by the old rule stay right: they get as many reported pieces as they left out.
--   Also counts.taken_back_at: when somebody who may not decide counts took this one back, until an admin has seen it. Its product is
--   to be counted (open_counts) until a later count stands, and an admin sees both numbers: the review kind counted_twice.
--   Also count_tasks.asked_at: a site has to count this product again, because something at that time says that its stock can be wrong
--   (countModel.ask). It is to be counted until a count made after that stands, on whatever day; one that waits holds it back meanwhile.
--   Also the status closed of a count: the extra pieces that it found are those of a transfer, which puts them in the stock itself.
--   Also an index for the write-offs of a product at a site, which every count reads.
-- One transaction, giving up after 5s of waiting for a lock (see 005). Idempotent.
-- Run it after 026 and before deploying the code that uses it; the older code works with it.
-- Tests: database/tests/migration028.test.js, countWriteOff.test.js, countTwice.test.js, countAgain.test.js, countRandom.test.js (pnpm test).

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION invex.fn_count_expected(p_counted INTEGER, p_stock INTEGER, p_reported INTEGER)
RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_counted >= p_stock THEN p_stock
              WHEN p_counted <= low THEN low
              WHEN p_counted - low <= 5 AND (p_counted - low) * 10::bigint <= low THEN p_counted
              WHEN p_stock - p_counted <= 5 AND (p_stock - p_counted) * 10::bigint <= p_stock THEN p_counted
              WHEN p_stock - p_counted < p_counted - low THEN p_stock
              ELSE low END
    FROM (SELECT LEAST(p_stock, GREATEST(0, p_stock - p_reported)) AS low) x
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attrdef WHERE adrelid = 'invex.counts'::regclass AND pg_get_expr(adbin, adrelid) LIKE '%fn_count_expected%') THEN
    RETURN;
  END IF;
  UPDATE invex.counts SET reported = stock - counted WHERE counted < stock AND counted > stock - reported;
  ALTER TABLE invex.counts
    DROP COLUMN difference,
    DROP COLUMN expected,
    ADD COLUMN expected   INTEGER GENERATED ALWAYS AS (invex.fn_count_expected(counted, stock, reported)) STORED,
    ADD COLUMN difference INTEGER GENERATED ALWAYS AS (counted - invex.fn_count_expected(counted, stock, reported)) STORED;
END $$;

ALTER TABLE invex.counts ADD COLUMN IF NOT EXISTS taken_back_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_counts_taken_back ON invex.counts (location_id, product_id) WHERE taken_back_at IS NOT NULL;

ALTER TABLE invex.counts
    DROP CONSTRAINT IF EXISTS counts_status_check,
    ADD CONSTRAINT counts_status_check CHECK (status IN ('matched', 'corrected', 'waiting', 'approved', 'refused', 'closed', 'undone'));

ALTER TABLE invex.stock_reviews
    DROP CONSTRAINT IF EXISTS stock_reviews_kind_check,
    ADD CONSTRAINT stock_reviews_kind_check
        CHECK (kind IN ('short', 'expired_lot', 'lot_changed', 'clock', 'write_off', 'held', 'person', 'no_barcode', 'label_used',
                        'other_product', 'pack_size', 'transfer_difference', 'separate_delivery', 'count_difference', 'count_changed', 'counted_twice'));

ALTER TABLE invex.count_tasks ADD COLUMN IF NOT EXISTS asked_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_count_tasks_asked ON invex.count_tasks (location_id, product_id) WHERE asked_at IS NOT NULL;

CREATE OR REPLACE VIEW invex.open_counts AS
SELECT location_id, product_id FROM invex.count_tasks
 WHERE day = (now() AT TIME ZONE 'Asia/Manila')::date AND count_id IS NULL AND asked_at IS NULL
UNION
SELECT t.location_id, t.product_id FROM invex.count_tasks t
 WHERE t.asked_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM invex.counts n
   WHERE n.product_id = t.product_id AND n.location_id = t.location_id
     AND (n.status = 'waiting' OR (n.made_at > t.asked_at AND n.status NOT IN ('refused', 'closed', 'undone'))))
UNION
SELECT c.location_id, c.product_id FROM invex.counts c
 WHERE c.taken_back_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM invex.counts n
   WHERE n.product_id = c.product_id AND n.location_id = c.location_id AND n.created_at > c.taken_back_at AND n.status <> 'undone');

CREATE INDEX IF NOT EXISTS idx_stock_reviews_write_offs ON invex.stock_reviews (product_id, location_id) WHERE kind = 'write_off';

REVOKE EXECUTE ON FUNCTION invex.fn_count_expected(INTEGER, INTEGER, INTEGER) FROM PUBLIC;

-- Supabase's API roles too, by name (as 010 does).
DO $$
DECLARE
  api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION invex.fn_count_expected(integer, integer, integer) FROM %I', api_role);
  END LOOP;
END $$;

COMMIT;
