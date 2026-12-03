-- Close the DELETE + INSERT rewrite path for the server-side service_role.
--
-- The CAS trigger guards INSERT/UPDATE, but DELETE and TRUNCATE are not row
-- triggers. A leaked service_role key could therefore delete a public.sync row
-- and insert a forged snapshot, bypassing the CAS barrier entirely. Keep the
-- DML the server needs (SELECT/INSERT/UPDATE, all CAS-gated) and move
-- destructive maintenance to the direct SQL owner.
--
-- Trust boundary: service_role is a trusted platform principal. It retains
-- UPDATE, which the CAS trigger enforces, together with the non-destructive
-- maintenance privileges, but loses DELETE/TRUNCATE, so a leaked key can no
-- longer rewrite a row through a delete+insert sequence over the Data API.
-- Untrusted clients (anon/authenticated) never hold these privileges, and
-- owner-only direct SQL remains the destructive-maintenance path.
--
-- Rollback:
--   GRANT DELETE, TRUNCATE ON TABLE public.sync TO service_role;

BEGIN;

REVOKE DELETE, TRUNCATE ON TABLE public.sync FROM service_role;

COMMIT;
