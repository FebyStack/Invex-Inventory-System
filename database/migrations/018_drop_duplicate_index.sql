-- 018: drop idx_batches_expiry, an exact copy of idx_invex_batches_expiry (product_batches(expiry_date) WHERE
-- is_deleted = FALSE). database.sql creates the second; 004b used to create the first. Postgres kept both and
-- updated both on every batch write. A fresh build no longer creates it, so here this only cleans existing databases.
-- Idempotent.
DROP INDEX IF EXISTS invex.idx_batches_expiry;
