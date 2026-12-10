-- 011: Ask Invex. fn_top_movers answers "fast / slow movers"; ask_history remembers each user's past questions.
-- Idempotent. Tests: database/tests/ask.test.js (pnpm test).

-- Units sent out (OUT orders, by source location) in the last p_days days, per product and location.
-- "Today" is the Asia/Manila date (the database runs on UTC on Supabase).
-- Only stock rows with a location SKU count; sku is that row's own location SKU. p_location_id NULL = every location.
CREATE OR REPLACE FUNCTION invex.fn_top_movers(
    p_location_id INTEGER,
    p_days        INTEGER DEFAULT 30,
    p_limit       INTEGER DEFAULT 10,
    p_slowest     BOOLEAN DEFAULT FALSE
)
RETURNS TABLE (
    product_id    INTEGER,
    sku           VARCHAR,
    product_name  VARCHAR,
    location_id   INTEGER,
    location_name VARCHAR,
    units_out     BIGINT,
    on_hand       INTEGER
)
LANGUAGE sql STABLE SET search_path = '' AS $$
    SELECT m.* FROM (
    SELECT p.id AS product_id, ps.location_sku AS sku, p.name AS product_name, l.id AS location_id, l.name AS location_name,
           COALESCE((
               SELECT SUM(oi.quantity)
                 FROM invex.order_items oi
                 JOIN invex.orders o ON o.id = oi.order_id
                WHERE oi.product_id = p.id
                  AND oi.is_deleted = FALSE
                  AND o.is_deleted = FALSE
                  AND o.order_type = 'OUT'
                  AND o.source_location_id = l.id
                  AND o.order_date::date > (now() AT TIME ZONE 'Asia/Manila')::date - p_days
           ), 0)::BIGINT AS units_out,
           ps.quantity AS on_hand
      FROM invex.active_products p
      JOIN invex.product_stock ps ON ps.product_id = p.id AND ps.location_sku IS NOT NULL
      JOIN invex.locations l ON l.id = ps.location_id AND l.is_deleted = FALSE
     WHERE p_location_id IS NULL OR ps.location_id = p_location_id
    ) m
     ORDER BY CASE WHEN p_slowest THEN m.units_out ELSE -m.units_out END, m.product_name, m.location_name
     LIMIT p_limit;
$$;

-- Per-user question cache. No soft delete: it is pruned by hard delete (exception to "soft deletes everywhere").
CREATE TABLE IF NOT EXISTS invex.ask_history (
    id            SERIAL PRIMARY KEY,
    user_id       INT          NOT NULL REFERENCES invex.users(id) ON DELETE CASCADE,
    question_norm VARCHAR(300) NOT NULL,
    question      VARCHAR(300) NOT NULL,
    tool          VARCHAR(40)  NOT NULL,
    params        JSONB        NOT NULL DEFAULT '{}',
    rows_hash     CHAR(64),
    answer        VARCHAR(1000),
    use_count     INT          NOT NULL DEFAULT 1,
    last_used_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
    UNIQUE (user_id, question_norm)
);

CREATE INDEX IF NOT EXISTS idx_ask_history_user_last_used
    ON invex.ask_history (user_id, last_used_at DESC);

-- anon / authenticated exist on Supabase, not on a local database.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        REVOKE ALL ON invex.ask_history FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        REVOKE ALL ON invex.ask_history FROM authenticated;
    END IF;
END $$;
