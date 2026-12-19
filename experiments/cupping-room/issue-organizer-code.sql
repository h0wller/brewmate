-- Run as the administrator in the SQL Editor of the separate cupping project.
-- Copy the returned organizer_code privately. It can create one room, expires
-- after 1 hour, and is not the invite code or a database connection secret.
WITH generated AS MATERIALIZED (
  SELECT replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') AS organizer_code
), saved AS (
  INSERT INTO bm_cupping_v1.organizers(digest, expires_at)
  SELECT encode(sha256(convert_to(organizer_code, 'UTF8')), 'hex'), statement_timestamp() + interval '1 hour'
  FROM generated
  RETURNING expires_at
)
SELECT generated.organizer_code, saved.expires_at FROM generated CROSS JOIN saved;
