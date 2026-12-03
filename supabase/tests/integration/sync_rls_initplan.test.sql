-- Verify the three row-code policies evaluate request.headers through
-- scalar subqueries (InitPlan candidates) and preserve the original behavior.
-- Run after all sync migrations on a disposable PostgreSQL instance only.

BEGIN;

DO $policy_shape$
DECLARE
  policy_row record;
  expression text;
  expression_count integer := 0;
  select_position integer;
  setting_position integer;
BEGIN
  IF (SELECT count(*) FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'sync'
        AND roles @> ARRAY['anon']::name[]
        AND cmd IN ('SELECT', 'INSERT', 'UPDATE')) <> 3 THEN
    RAISE EXCEPTION 'TEST_FAILED: expected exactly three anon sync command policies';
  END IF;

  FOR policy_row IN
    SELECT policyname, cmd, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'sync'
      AND policyname IN ('sync_select_by_code', 'sync_insert_by_code', 'sync_update_by_code')
  LOOP
    FOREACH expression IN ARRAY ARRAY[policy_row.qual, policy_row.with_check] LOOP
      IF expression IS NULL THEN
        CONTINUE;
      END IF;
      expression_count := expression_count + 1;
      select_position := strpos(lower(expression), 'select');
      setting_position := strpos(lower(expression), 'current_setting');
      IF select_position = 0 OR setting_position <= select_position THEN
        RAISE EXCEPTION
          'TEST_FAILED: policy % % expression does not wrap current_setting in a scalar SELECT: %',
          policy_row.policyname, policy_row.cmd, expression;
      END IF;
      IF (length(lower(expression)) - length(replace(lower(expression), 'current_setting', ''))) / length('current_setting') <> 1 THEN
        RAISE EXCEPTION
          'TEST_FAILED: policy % % expression must evaluate request.headers exactly once: %',
          policy_row.policyname, policy_row.cmd, expression;
      END IF;
    END LOOP;
  END LOOP;

  IF expression_count <> 4 THEN
    RAISE EXCEPTION 'TEST_FAILED: expected four policy expressions, found %', expression_count;
  END IF;
END;
$policy_shape$;

-- Seed one row as owner before exercising the anon role.
INSERT INTO public.sync(id, data)
VALUES ('QA-RLS-INITPLAN', '{"value":1}');

SET LOCAL ROLE anon;
SELECT set_config('request.method', 'GET', true);
SELECT set_config('request.path', '/rest/v1/sync', true);
SELECT set_config('request.headers', '{"x-sync-code":"QA-RLS-INITPLAN"}', true);

-- Verify the planner turns the uncorrelated policy lookup into an InitPlan.
DO $query_plan$
DECLARE
  plan_line text;
  plan_text text := '';
BEGIN
  FOR plan_line IN EXECUTE
    'EXPLAIN (COSTS OFF) SELECT id FROM public.sync WHERE id = ''QA-RLS-INITPLAN'''
  LOOP
    plan_text := plan_text || E'\\n' || plan_line;
  END LOOP;

  IF position('InitPlan' IN plan_text) = 0 THEN
    RAISE EXCEPTION 'TEST_FAILED: request.headers lookup was not planned as an InitPlan: %', plan_text;
  END IF;
END;
$query_plan$;

DO $matching_select$
DECLARE visible_rows integer;
BEGIN
  SELECT count(*) INTO visible_rows FROM public.sync WHERE id = 'QA-RLS-INITPLAN';
  IF visible_rows <> 1 THEN
    RAISE EXCEPTION 'TEST_FAILED: matching x-sync-code must read its sync row';
  END IF;
END;
$matching_select$;

SELECT set_config('request.headers', '{"x-sync-code":"QA-RLS-WRONG"}', true);
DO $wrong_code_select$
DECLARE visible_rows integer;
BEGIN
  SELECT count(*) INTO visible_rows FROM public.sync WHERE id = 'QA-RLS-INITPLAN';
  IF visible_rows <> 0 THEN
    RAISE EXCEPTION 'TEST_FAILED: wrong x-sync-code exposed a sync row';
  END IF;
END;
$wrong_code_select$;

-- The RLS expression must retain its original fail-closed JSON cast behavior.
SELECT set_config('request.headers', 'not-json', true);
DO $malformed_headers$
BEGIN
  BEGIN
    PERFORM count(*) FROM public.sync WHERE id = 'QA-RLS-INITPLAN';
    RAISE EXCEPTION 'TEST_FAILED: malformed request.headers did not fail';
  EXCEPTION WHEN invalid_text_representation THEN
    NULL;
  END;
END;
$malformed_headers$;

-- Matching code permits INSERT; another row id is rejected by WITH CHECK.
SELECT set_config('request.method', 'POST', true);
SELECT set_config('request.headers', '{"x-sync-code":"QA-RLS-INITPLAN-INSERT"}', true);
INSERT INTO public.sync(id, data)
VALUES ('QA-RLS-INITPLAN-INSERT', '{"value":2}');

SELECT set_config('request.headers', '{"x-sync-code":"QA-RLS-INITPLAN"}', true);
DO $wrong_code_insert$
BEGIN
  BEGIN
    INSERT INTO public.sync(id, data)
    VALUES ('QA-RLS-INITPLAN-INSERT-DENIED', '{"value":3}');
    RAISE EXCEPTION 'TEST_FAILED: mismatched x-sync-code unexpectedly inserted a row';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END;
$wrong_code_insert$;

-- Matching code permits a CAS PATCH. RLS still filters a mismatched code to zero rows.
SELECT set_config('request.headers', '{"x-sync-code":"QA-RLS-INITPLAN"}', true);
DO $matching_update$
DECLARE
  expected_version text;
  affected integer;
BEGIN
  SELECT updated_at::text INTO expected_version
  FROM public.sync WHERE id = 'QA-RLS-INITPLAN';
  PERFORM set_config('request.method', 'PATCH', true);
  PERFORM set_config('request.headers', json_build_object(
    'x-sync-code', 'QA-RLS-INITPLAN',
    'x-sync-expected-updated-at', expected_version
  )::text, true);
  UPDATE public.sync
  SET data = '{"value":4}', updated_at = clock_timestamp()
  WHERE id = 'QA-RLS-INITPLAN';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN
    RAISE EXCEPTION 'TEST_FAILED: matching x-sync-code and CAS token must update exactly one row';
  END IF;
END;
$matching_update$;

DO $wrong_code_update$
DECLARE affected integer;
BEGIN
  PERFORM set_config('request.headers', json_build_object(
    'x-sync-code', 'QA-RLS-WRONG',
    'x-sync-expected-updated-at', (SELECT updated_at::text FROM public.sync WHERE id = 'QA-RLS-INITPLAN')
  )::text, true);
  UPDATE public.sync
  SET data = '{"value":5}', updated_at = clock_timestamp()
  WHERE id = 'QA-RLS-INITPLAN';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN
    RAISE EXCEPTION 'TEST_FAILED: wrong x-sync-code must not update a sync row';
  END IF;
END;
$wrong_code_update$;

RESET ROLE;
ROLLBACK;

SELECT 'sync RLS InitPlan shape and row-code behavior passed; transaction rolled back' AS result;
