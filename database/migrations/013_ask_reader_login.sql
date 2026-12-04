-- 013: Ask Invex layer 3 gets its own database login. AI-written SELECTs connect as invex_ask_reader
-- (backend/services/askSql.js, ASK_DB_USER / ASK_DB_PASSWORD), never as the app's postgres login, so a query
-- cannot SET ROLE back to postgres: the reader belongs to no other role. 012's grants (SELECT on the ask views
-- only) stay as they are. Idempotent. Tests: database/tests/askSql.test.js (pnpm test).
--
-- MANUAL STEP (the admin, once, never committed): give the login a password, then put it in the backend's env:
--   ALTER ROLE invex_ask_reader PASSWORD '<choose a long random password>';
--   ASK_DB_USER=invex_ask_reader (on Supabase's pooler: invex_ask_reader.<project-ref>), ASK_DB_PASSWORD=<that password>
-- Without ASK_DB_USER the backend turns custom questions off.

DO $$
DECLARE
    r record;
BEGIN
    -- Created NOLOGIN by 012 with no special attributes; only touch them if someone changed them.
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'invex_ask_reader'
                  AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication)) THEN
        ALTER ROLE invex_ask_reader NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS NOREPLICATION;
    END IF;
    -- The reader must belong to no role (it could SET ROLE to it).
    FOR r IN SELECT g.rolname FROM pg_auth_members m
               JOIN pg_roles g ON g.oid = m.roleid
               JOIN pg_roles u ON u.oid = m.member
              WHERE u.rolname = 'invex_ask_reader' LOOP
        EXECUTE format('REVOKE %I FROM invex_ask_reader', r.rolname);
    END LOOP;
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO invex_ask_reader', current_database());
END $$;

ALTER ROLE invex_ask_reader LOGIN NOINHERIT;
ALTER ROLE invex_ask_reader SET default_transaction_read_only = on;
ALTER ROLE invex_ask_reader SET statement_timeout = '3s';
ALTER ROLE invex_ask_reader SET search_path = '';
