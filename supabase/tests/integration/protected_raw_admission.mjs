// #221 C2b: disposable, read-only admission experiment. Not an HTTP route,
// authentication boundary, streaming resource limit or production writer.
import { inspectRawJsonFidelity } from '../../../src/migration/rawJsonInspection.ts'

export const MAX_BUFFERED_BYTES = 1024 * 1024
const PG_CODES = new Set([
  'ok', 'invalid_json', 'ambiguous_json', 'invalid_encoding',
  'unsupported_jsonb', 'raw_json_limit', 'not_authorized',
])

/** Internal shared admission: only a successful outcome exposes the owned
 * byte snapshot and its strict decoded text to trusted server code.
 * Refusals contain no input values.
 */
export function inspectBufferedRawRequest(input) {
  if (!(input instanceof Uint8Array)) return { status: 'invalid_json' }
  if (input.byteLength > MAX_BUFFERED_BYTES) return { status: 'raw_json_limit' }

  // Snapshot before decoding and before the first await. The caller's later
  // mutation must not affect the bytes that are inspected and forwarded.
  const snapshot = Buffer.from(input)
  let decoded
  try {
    // ignoreBOM=true preserves an initial U+FEFF for strict JSON inspection,
    // instead of silently removing it. PostgreSQL text cannot contain raw NUL.
    decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(snapshot)
    if (decoded.includes('\0')) return { status: 'invalid_encoding' }
  } catch {
    return { status: 'invalid_encoding' }
  }

  const check = inspectRawJsonFidelity(decoded)
  if (check !== 'ok') return { status: check }
  if (!/^[ \t\r\n]*\{/.test(decoded)) return { status: 'invalid_json' }
  return { status: 'ok', snapshot, decoded }
}

/** Existing read-only PG diagnostic transport contract, unchanged.
 * No retries or decoded-value reserialization.
 */
export async function admitRawRequest(input, trustedForward) {
  const admission = inspectBufferedRawRequest(input)
  if (admission.status !== 'ok') return admission.status
  try {
    const response = await trustedForward(admission.snapshot)
    if (response?.status !== 200 || !PG_CODES.has(response.body)) {
      return 'upstream_failure'
    }
    return response.body
  } catch {
    return 'upstream_failure'
  }
}
