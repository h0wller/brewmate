// RED scaffold, not runtime. B2a #161.
export const STAGE_STORE = 'protected-stage'
export const STAGE_SLOT = 'legacy-capture-v1'
export async function stageEnvelope() { return { status: 'storage_failed' } }
