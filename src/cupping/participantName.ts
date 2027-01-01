// User-selected display label, not a credential or unique identity.
export const PARTICIPANT_NAME_MAX = 80
export function normalizeParticipantName(value:unknown):string|null {
  if (typeof value !== 'string' || value.length > PARTICIPANT_NAME_MAX || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) return null
  const name = value.trim()
  return name && /[^\p{White_Space}\p{Cf}]/u.test(name) ? name : null
}
