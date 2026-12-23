-- 027: what the super admin's System page shows, and the nightly backup.
--   1. invex.security_events: wrong passwords and PINs. The name is kept only when an account has it, never what was typed.
--   2. invex.server_errors: what went wrong inside the server, without anything that was sent to it.
--      Both keep 90 days, and only so many rows an hour and a day (backend/models/eventModel.js).
--   3. invex.push_failures: messages that did not reach a browser, counted per hour and reason.
--   4. invex.backup_runs: one row per backup. `day` (Manila) is empty for one somebody asked for. Two unique indexes do the
--      claiming: one a night, and one at a time. `stopped`: cut off by a server that stopped, so the night is free for another try.
--      `folder`: BACKUP_DIR of a good one, to see that its disk is missing. `set_up` is false when the server had no key or
--      folder for it, so that server does not take the night from the one that has. `time_zone`: what the columns without a zone
--      were written in; restoring sets it again.
--   5. users.guide_seen_at: when someone closed the first-use guide.
--   6. notifications: the type BACKUP, added to the types there are.
-- One transaction, giving up after 5s of waiting for a lock (see 005). Idempotent.
-- Run it BEFORE deploying the code that uses it; the older code keeps working. It needs 023, not 025 or 026.
-- Tests: database/tests/migration027.test.js, system.test.js, backup.test.js (pnpm test).

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS invex.security_events (
    id         BIGSERIAL   PRIMARY KEY,
    type       VARCHAR(30) NOT NULL CHECK (type IN ('sign_in_failed', 'pin_failed', 'pin_locked', 'account_disabled_try')),
    user_id    INTEGER     REFERENCES invex.users(id) ON DELETE SET NULL,
    username   VARCHAR(50),
    device_id  INTEGER     REFERENCES invex.devices(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_security_events_created_at ON invex.security_events (created_at);

CREATE TABLE IF NOT EXISTS invex.server_errors (
    id         BIGSERIAL    PRIMARY KEY,
    method     VARCHAR(10)  NOT NULL,
    path       VARCHAR(200) NOT NULL,
    status     SMALLINT     NOT NULL,
    message    VARCHAR(300) NOT NULL,
    user_id    INTEGER      REFERENCES invex.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_server_errors_created_at ON invex.server_errors (created_at);

CREATE TABLE IF NOT EXISTS invex.push_failures (
    hour   TIMESTAMPTZ  NOT NULL,
    reason VARCHAR(100) NOT NULL,
    count  INTEGER      NOT NULL DEFAULT 1,
    PRIMARY KEY (hour, reason)
);

CREATE TABLE IF NOT EXISTS invex.backup_runs (
    id          SERIAL      PRIMARY KEY,
    day         DATE,
    set_up      BOOLEAN     NOT NULL DEFAULT TRUE,
    started_by  INTEGER     REFERENCES invex.users(id) ON DELETE SET NULL,
    started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ,
    ok          BOOLEAN,
    bytes       BIGINT,
    file        VARCHAR(60),
    message     VARCHAR(300),
    stopped     BOOLEAN     NOT NULL DEFAULT FALSE,
    folder      TEXT,
    time_zone   VARCHAR(60) NOT NULL DEFAULT current_setting('TimeZone'),
    CONSTRAINT backup_runs_finished_check CHECK ((finished_at IS NULL) = (ok IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS backup_runs_one_a_night ON invex.backup_runs (day, set_up) WHERE NOT stopped;
CREATE UNIQUE INDEX IF NOT EXISTS backup_runs_one_at_a_time ON invex.backup_runs ((finished_at IS NULL)) WHERE finished_at IS NULL;

ALTER TABLE invex.users ADD COLUMN IF NOT EXISTS guide_seen_at TIMESTAMPTZ;

-- Parts built at the same time add types of their own: whatever the list holds now stays in it.
DO $$
DECLARE
    v_types text;
BEGIN
    SELECT pg_get_expr(conbin, conrelid) INTO v_types FROM pg_constraint
     WHERE conrelid = 'invex.notifications'::regclass AND conname = 'notifications_type_check';
    IF v_types NOT LIKE '%''BACKUP''%' THEN
        ALTER TABLE invex.notifications DROP CONSTRAINT notifications_type_check;
        EXECUTE format('ALTER TABLE invex.notifications ADD CONSTRAINT notifications_type_check CHECK (%s OR type = ''BACKUP'')', v_types);
    END IF;
END $$;

REVOKE ALL ON invex.security_events, invex.server_errors, invex.push_failures, invex.backup_runs FROM PUBLIC;

-- Supabase's API roles too, by name (as 010 does), in case default privileges on invex ever grant them.
DO $$
DECLARE
  api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    EXECUTE format('REVOKE ALL ON invex.security_events, invex.server_errors, invex.push_failures, invex.backup_runs FROM %I', api_role);
    EXECUTE format('REVOKE ALL ON SEQUENCE invex.security_events_id_seq, invex.server_errors_id_seq, invex.backup_runs_id_seq FROM %I', api_role);
  END LOOP;
END $$;

COMMIT;
