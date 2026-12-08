import { createHash } from 'node:crypto';

export const runFields = Object.freeze(['pairId', 'variant', 'position', 'planSha', 'variantSha', 'taskSha', 'model', 'environmentSha', 'tokenLimit', 'wallMs']);
const fields = ['version', 'runId', 'issue', 'startedAt', ...runFields];
const sha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const id = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
export const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
export const exact = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));

export function validateAssignment(value, approvedSha) {
  if (!exact(value, fields) || value.version !== 1 || !uuid(value.runId) || !positive(value.issue) || !timestamp(value.startedAt) || !digest(value.planSha) || !id(value.pairId) || !['baseline', 'candidate'].includes(value.variant) || ![1, 2].includes(value.position) || !sha(value.variantSha) || !sha(value.taskSha) || !sha(value.environmentSha) || !id(value.model) || !positive(value.tokenLimit) || !positive(value.wallMs) || !digest(approvedSha)) throw new Error('INVALID_RUN_BINDING');
  // Flat, validated scalars only. The independently retained pin is not a signature.
  const canonical = JSON.stringify(Object.fromEntries([...fields].sort().map(key => [key, value[key]])));
  if (createHash('sha256').update(canonical).digest('hex') !== approvedSha) throw new Error('INVALID_RUN_BINDING');
  return value;
}
