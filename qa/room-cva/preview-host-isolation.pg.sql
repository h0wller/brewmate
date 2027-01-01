-- Disposable PostgreSQL QA only; input is the synthetic account created by test-host.sh.
INSERT INTO bm_cupping_preview_host.access VALUES (encode(sha256(convert_to(repeat('de',32),'UTF8')),'hex'));
SELECT set_config('qa.preview_host_id', :'host_id', false);
DO $$
DECLARE
  preview_token text := repeat('de',32);
  legacy_token text := repeat('ab',32);
  room_id text := repeat('f',32);
  proof text := 'host-google:' || current_setting('qa.preview_host_id') || ':preview-qa';
BEGIN
  IF NOT public.bm_cupping_preview_host_create(room_id,'{"test":"preview"}'::jsonb,proof,preview_token) THEN
    RAISE EXCEPTION 'Preview host did not create its own room';
  END IF;
  IF public.bm_cupping_preview_host_read(room_id,preview_token)->'state'->>'test' IS DISTINCT FROM 'preview' OR
     public.bm_cupping_v1_read(room_id,legacy_token) IS NOT NULL THEN
    RAISE EXCEPTION 'Room state was not isolated';
  END IF;
  BEGIN
    PERFORM public.bm_cupping_preview_host_read(room_id,legacy_token);
    RAISE EXCEPTION 'Legacy token crossed Preview namespace';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.bm_cupping_v1_read(room_id,preview_token);
    RAISE EXCEPTION 'Preview token crossed production namespace';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF has_table_privilege('anon','bm_cupping_preview_host.rooms','SELECT') OR
     has_table_privilege('authenticated','bm_cupping_preview_host.hosts','SELECT') OR
     NOT EXISTS (SELECT 1 FROM bm_cupping_preview_host.hosts WHERE user_id=current_setting('qa.preview_host_id')::uuid) THEN
    RAISE EXCEPTION 'Preview owner or direct access constraint failed';
  END IF;
END $$;
