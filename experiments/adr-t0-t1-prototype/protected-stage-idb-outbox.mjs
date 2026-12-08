// I1 (#185) RED: isolated outbox experiment, no runtime.
export const OUTBOX_SLOT='experimental-protected-outbox-v1'
export async function prepareProtectedOperation(){return {status:'storage_failed'}}
export async function readProtectedOperation(){return {status:'storage_failed'}}
export async function resumeProtectedOperation(){return {status:'storage_failed'}}
