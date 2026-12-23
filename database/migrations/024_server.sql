-- 024: only the app's own login may run the functions and procedures of the schema. Must come after every CREATE
-- FUNCTION / PROCEDURE of 024: PostgreSQL lets everybody run a new one until this is taken away.
-- Idempotent. Tests: database/tests/functions.test.js (pnpm test).

BEGIN;

REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA invex FROM PUBLIC;
-- Supabase's API roles too, by name (as 010 does), in case default privileges on invex ever grant them.
DO $$
DECLARE
  api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA invex FROM %I', api_role);
  END LOOP;
END $$;
-- The ask_v_ views use this one, and a view runs its functions as whoever reads it.
GRANT EXECUTE ON FUNCTION invex.fn_product_label(VARCHAR, VARCHAR) TO invex_ask_reader;

COMMIT;
