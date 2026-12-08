-- #221 C3a: remove only late disposable gateway privileges and role.
BEGIN;
REVOKE EXECUTE ON FUNCTION public.protected_write_receipt_probe(text,integer,integer,timestamptz,uuid,jsonb),
 public.protected_write_raw_receipt_probe(bytea)
 FROM brewmate_protected_gateway;
REVOKE USAGE ON SCHEMA public FROM brewmate_protected_gateway;
REVOKE brewmate_protected_gateway FROM authenticator;
DROP ROLE brewmate_protected_gateway;
DO $audit$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='brewmate_protected_gateway') THEN
   RAISE EXCEPTION 'C3a gateway role not removed';
 END IF;
 RAISE NOTICE 'PASS #221 C3a temporary gateway role removed';
END;
$audit$;
COMMIT;
-- Existing fixture cleanup immediately follows, removing the modified
-- request_subject helper, policies, all synthetic rows and receipts.
