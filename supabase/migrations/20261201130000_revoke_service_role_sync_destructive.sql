-- Close the DELETE + INSERT rewrite path for the server-side service_role.
--
-- The CAS trigger guards INSERT/UPDATE, but DELETE and TRUNCATE are not row
-- triggers. A leaked service_role key could therefore delete a public.sync row
-- and insert a forged snapshot, bypassing the CAS barrier entirely. Keep the
-- DML the server needs (SELECT/INSERT/UPDATE, all CAS-gated) and move
-- destructive maintenance to the direct SQL owner.
--
-- Rollback:
--   GRANT DELETE, TRUNCATE ON TABLE public.sync TO service_role;

BEGIN;

REVOKE DELETE, TRUNCATE ON TABLE public.sync FROM service_role;

COMMIT;
