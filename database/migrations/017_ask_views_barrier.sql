-- 017: make the Ask Invex views security barriers (012 now creates them this way; this updates databases that ran
-- 012 before). Without it Postgres may evaluate the asker's WHERE before the view's location filter, so a condition
-- that errors on some rows (1/0, a failed cast) reveals rows at other locations through "error" vs "answer".
-- Idempotent. Tests: database/tests/askSql.test.js (pnpm test).

ALTER VIEW invex.ask_v_stock       SET (security_barrier = true);
ALTER VIEW invex.ask_v_products    SET (security_barrier = true);
ALTER VIEW invex.ask_v_orders      SET (security_barrier = true);
ALTER VIEW invex.ask_v_order_lines SET (security_barrier = true);
ALTER VIEW invex.ask_v_batches     SET (security_barrier = true);
ALTER VIEW invex.ask_v_adjustments SET (security_barrier = true);
ALTER VIEW invex.ask_v_locations   SET (security_barrier = true);
ALTER VIEW invex.ask_v_stock_value SET (security_barrier = true);
ALTER VIEW invex.ask_v_order_value SET (security_barrier = true);
ALTER VIEW invex.ask_v_suppliers   SET (security_barrier = true);
