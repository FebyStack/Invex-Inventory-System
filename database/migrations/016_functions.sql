-- 016: the four read functions from the plan's 006_functions (never merged). fn_validate_stock_out, the fifth,
-- came in 015. Each one returns exactly what the API returned before, so the endpoints that now call them answer
-- the same:
--   fn_get_available_stock   GET /api/products/:id/stock           (backend/src/models/stockModel.js)
--   fn_get_low_stock         GET /api/reports/low-stock            (backend/models/reportModel.js)
--   fn_get_expiring_batches  GET /api/reports/expiring, GET /api/batches/expiring (reportModel.js, batchModel.js)
--   fn_calculate_order_total GET /api/orders, GET /api/orders/:id  (backend/models/orderModel.js, total_amount)
-- All are read-only (STABLE), run as the caller, and qualify every name. Idempotent.
-- Tests: database/tests/functions.test.js (pnpm test).

-- Units on hand of a product at a location; 0 when it was never stocked there.
CREATE OR REPLACE FUNCTION invex.fn_get_available_stock(p_product_id INTEGER, p_location_id INTEGER)
RETURNS INTEGER
LANGUAGE plpgsql STABLE AS $$
DECLARE
    v_quantity INTEGER;
BEGIN
    SELECT ps.quantity INTO v_quantity
      FROM invex.product_stock ps
     WHERE ps.product_id = p_product_id AND ps.location_id = p_location_id;
    RETURN COALESCE(v_quantity, 0);
END;
$$;

-- Value of an order: the sum of quantity x unit price over its live items; 0 for an order with none.
CREATE OR REPLACE FUNCTION invex.fn_calculate_order_total(p_order_id INTEGER)
RETURNS NUMERIC(12, 2)
LANGUAGE sql STABLE AS $$
    SELECT COALESCE(SUM(oi.quantity * oi.unit_price), 0)::NUMERIC(12, 2)
      FROM invex.order_items oi
     WHERE oi.order_id = p_order_id AND oi.is_deleted = FALSE;
$$;

-- Products at or below their reorder level, at one location or (NULL) all of them. Only rows with a location SKU,
-- i.e. products actually stocked there; products with no reorder level are never low. Worst shortfall first.
CREATE OR REPLACE FUNCTION invex.fn_get_low_stock(p_location_id INTEGER DEFAULT NULL)
RETURNS TABLE (
    product_id    INTEGER,
    sku           VARCHAR,
    product_name  VARCHAR,
    location_name VARCHAR,
    current_stock INTEGER,
    reorder_level INTEGER
)
LANGUAGE sql STABLE AS $$
    SELECT p.id,
           COALESCE(ps.location_sku, p.sku)::VARCHAR,
           p.name::VARCHAR,
           l.name::VARCHAR,
           ps.quantity::INTEGER,
           p.reorder_level::INTEGER
      FROM invex.active_products p
      JOIN invex.product_stock ps
        ON ps.product_id = p.id
       AND ps.location_sku IS NOT NULL
       AND (p_location_id IS NULL OR ps.location_id = p_location_id)
      JOIN invex.locations l
        ON l.id = ps.location_id
       AND l.is_deleted = FALSE
     WHERE p.reorder_level > 0
       AND ps.quantity <= p.reorder_level
     ORDER BY (ps.quantity - p.reorder_level) ASC, p.name ASC;
$$;

-- Live batches expiring within p_days (already-expired and empty batches included), at one location or all.
-- Soonest first. The Batches page narrows this to batches with stock that have not expired yet.
CREATE OR REPLACE FUNCTION invex.fn_get_expiring_batches(p_days INTEGER DEFAULT 30, p_location_id INTEGER DEFAULT NULL)
RETURNS TABLE (
    id                INTEGER,
    product_id        INTEGER,
    location_id       INTEGER,
    batch_no          VARCHAR,
    sku               VARCHAR,
    product_name      VARCHAR,
    location_name     VARCHAR,
    quantity          INTEGER,
    expiry_date       DATE,
    received_date     DATE,
    created_at        TIMESTAMP,
    today             DATE,
    days_until_expiry INTEGER
)
LANGUAGE sql STABLE AS $$
    SELECT pb.id,
           pb.product_id,
           pb.location_id,
           pb.batch_no::VARCHAR,
           COALESCE(ps.location_sku, p.sku)::VARCHAR,
           p.name::VARCHAR,
           l.name::VARCHAR,
           pb.quantity,
           pb.expiry_date,
           pb.received_date,
           pb.created_at::TIMESTAMP,
           CURRENT_DATE,
           (pb.expiry_date - CURRENT_DATE)::INTEGER
      FROM invex.product_batches pb
      JOIN invex.products p ON p.id = pb.product_id
      JOIN invex.locations l ON l.id = pb.location_id
      LEFT JOIN invex.product_stock ps
        ON ps.product_id = pb.product_id
       AND ps.location_id = pb.location_id
     WHERE pb.is_deleted = FALSE
       AND p.is_deleted = FALSE
       AND (p_location_id IS NULL OR pb.location_id = p_location_id)
       AND pb.expiry_date <= CURRENT_DATE + p_days
     ORDER BY pb.expiry_date ASC;
$$;

-- New functions are executable by PUBLIC by default. Only the app's login (their owner) calls these, as 015 does
-- for its functions: not the read-only invex_ask_reader, and not Supabase's API roles.
REVOKE EXECUTE ON FUNCTION
    invex.fn_get_available_stock(INTEGER, INTEGER),
    invex.fn_calculate_order_total(INTEGER),
    invex.fn_get_low_stock(INTEGER),
    invex.fn_get_expiring_batches(INTEGER, INTEGER)
FROM PUBLIC;

DO $$
DECLARE
  api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION
        invex.fn_get_available_stock(integer, integer),
        invex.fn_calculate_order_total(integer),
        invex.fn_get_low_stock(integer),
        invex.fn_get_expiring_batches(integer, integer)
      FROM %I', api_role);
  END LOOP;
END $$;
