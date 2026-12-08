-- C2c2 cleanup: disposable integration DB only, not a production migration.
-- Remove the experimental authorization path before the original ACL audit.
BEGIN;
DROP FUNCTION public.protected_raw_probe(bytea);
DROP FUNCTION public.protected_write_raw_receipt_probe(bytea);
DROP FUNCTION public.protected_read_probe(text,integer);
DROP FUNCTION public.protected_write_receipt_probe(text,integer,integer,timestamptz,uuid,jsonb);
DROP FUNCTION public.protected_write_probe(text,integer,integer,timestamptz,jsonb);
DROP POLICY protected_rpc_owner_read ON public.protected_dataset;
DROP POLICY protected_rpc_owner_update ON public.protected_dataset;
DELETE FROM public.protected_dataset WHERE code IN ('QA-C2C2-A','QA-C2C2-B');
ALTER POLICY protected_dataset_select_by_code ON public.protected_dataset
  USING (code = COALESCE(
    (SELECT current_setting('request.headers',true)::jsonb ->> 'x-protected-code'),''));
ALTER TABLE public.protected_dataset DROP COLUMN owner_subject;
REVOKE ALL PRIVILEGES ON TABLE public.protected_dataset FROM brewmate_protected_rpc_executor;
REVOKE UPDATE(data,generation) ON public.protected_dataset FROM brewmate_protected_rpc_executor;
REVOKE USAGE ON SCHEMA public FROM brewmate_protected_rpc_executor;
DROP SCHEMA protected_contract_test CASCADE;
DROP ROLE brewmate_protected_rpc_executor;

DO $audit$
BEGIN
 IF to_regprocedure('public.protected_raw_probe(bytea)') IS NOT NULL
    OR to_regprocedure('public.protected_write_raw_receipt_probe(bytea)') IS NOT NULL
    OR to_regprocedure('public.protected_write_probe(text,integer,integer,timestamp with time zone,jsonb)') IS NOT NULL
    OR to_regprocedure('public.protected_read_probe(text,integer)') IS NOT NULL
    OR to_regprocedure('public.protected_write_receipt_probe(text,integer,integer,timestamp with time zone,uuid,jsonb)') IS NOT NULL
    OR to_regnamespace('protected_contract_test') IS NOT NULL
    OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname='brewmate_protected_rpc_executor')
    OR EXISTS(SELECT 1 FROM public.protected_dataset WHERE code IN ('QA-C2C2-A','QA-C2C2-B'))
    OR EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.protected_dataset'::regclass
              AND attname='owner_subject' AND NOT attisdropped)
    OR EXISTS(SELECT 1 FROM pg_policy WHERE polrelid='public.protected_dataset'::regclass
              AND polname IN ('protected_rpc_owner_read','protected_rpc_owner_update')) THEN
   RAISE EXCEPTION 'C2c2 fixture not fully removed';
 END IF;
 RAISE NOTICE 'PASS C2c2 temporary RPC, role, helpers, policies and synthetic rows removed';
END;
$audit$;
NOTIFY pgrst,'reload schema';
COMMIT;
