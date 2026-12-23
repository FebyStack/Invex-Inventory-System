-- 024: a barcode may be on several products, and two more kinds of review.
--   1. product_barcodes: makers use one code for two strengths. An admin says so when saving the second product, and who scans it
--      chooses which one it is. Each product has its own row, with its own amount inside.
--   2. stock_reviews: `other_product` (the scanned barcode is on another product now) and `pack_size` (staff said how many are
--      inside a barcode).
-- One transaction, giving up after 5s of waiting for a lock (see 005). Idempotent. The older code keeps working on it.
-- Tests: database/tests/migration024codes.test.js, products.test.js, scan.test.js (pnpm test).

BEGIN;
SET LOCAL lock_timeout = '5s';

-- One row per product and code, instead of one per code.
ALTER TABLE invex.product_barcodes
    DROP CONSTRAINT IF EXISTS product_barcodes_code_key,
    DROP CONSTRAINT IF EXISTS product_barcodes_code_product_key,
    ADD CONSTRAINT product_barcodes_code_product_key UNIQUE (code, product_id);

-- The kinds of review, with the two new ones.
ALTER TABLE invex.stock_reviews
    DROP CONSTRAINT IF EXISTS stock_reviews_kind_check,
    ADD CONSTRAINT stock_reviews_kind_check
        CHECK (kind IN ('short', 'expired_lot', 'lot_changed', 'clock', 'write_off', 'held', 'person', 'no_barcode', 'label_used',
                        'other_product', 'pack_size'));

COMMIT;
