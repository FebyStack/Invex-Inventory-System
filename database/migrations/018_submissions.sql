-- 018: one row per saved stock submission, so a form sent twice (double tap, retry after a dropped connection) moves
-- the stock once. The row is written in the same transaction as the stock change (withTransaction), so a refused
-- submission leaves none. Keys come from the client's Idempotency-Key header (backend/middleware/submitOnce.js).
-- Idempotent. Tests: database/tests/submitOnce.test.js (pnpm test). Run it BEFORE deploying the code that uses it.

CREATE TABLE IF NOT EXISTS invex.submissions (
    user_id      INTEGER     NOT NULL REFERENCES invex.users(id) ON DELETE CASCADE,
    key          VARCHAR(64) NOT NULL,
    request_hash CHAR(64)    NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, key)
);

REVOKE ALL ON invex.submissions FROM PUBLIC;
