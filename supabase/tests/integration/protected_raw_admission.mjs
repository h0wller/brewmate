// #221 C2b: disposable, read-only admission experiment. Not an HTTP route,
// authentication boundary, streaming resource limit or production writer.
import { inspectRawJsonFidelity } from '../../../src/migration/rawJsonInspection.ts'

const MAX_BUFFERED_BYTES = 1024 * 1024
const PG_CODES = new Set([
  'ok', 'invalid_json', 'ambiguous_json', 'invalid_encoding',
  'unsupported_jsonb', 'raw_json_limit', 'not_authorized',
])

/** Validate a snapshot of the caller's buffered bytes before invoking the
 * trusted diagnostic transport once. Return only a known code. The callback
 * is server-owned (not caller-controlled in a deployed route); it must not
 * mutate the validated snapshot. No retries or decoded-value reserialization.
 */
export async function admitRawRequest(input, trustedForward) {
  if (!(input instanceof Uint8Array)) return 'invalid_json'
  if (input.byteLength > MAX_BUFFERED_BYTES) return 'raw_json_limit'

  // Snapshot before decoding and before the first await. The caller's later
  // mutation must not affect the bytes that are inspected and forwarded.
  const snapshot = Buffer.from(input)
  let decoded
  try {
    // ignoreBOM=true preserves an initial U+FEFF for strict JSON inspection,
    // instead of silently removing it. PostgreSQL text cannot contain raw NUL.
    decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(snapshot)
    if (decoded.includes('\0')) return 'invalid_encoding'
  } catch {
    return 'invalid_encoding'
  }

  const check = inspectRawJsonFidelity(decoded)
  if (check !== 'ok') return check
  if (!/^[ \t\r\n]*\{/.test(decoded)) return 'invalid_json'

  try {
    const response = await trustedForward(snapshot)
    if (response?.status !== 200 || !PG_CODES.has(response.body)) {
      return 'upstream_failure'
    }
    return response.body
  } catch {
    return 'upstream_failure'
  }
}
