// Type boundary for the pinned, unmodified #220 experimental module.
export const OUTBOX_SLOT: 'experimental-protected-outbox-v1'
type Scope = { subject: string; code: string }
type Receipt = { status: 'committed'; committed_generation: number; committed_updated_at: string }
type Failure = { status: 'invalid' | 'quota' | 'aborted' | 'storage_failed' | 'corrupt' | 'scope_mismatch' | 'divergent' | 'receipt_mismatch' | 'unconfirmed' }
type Absent = { status: 'absent' }
type ReadResult = Failure | Absent | { status: 'pending'; raw: string } | { status: 'committed'; raw: string; receipt: Receipt }
export function prepareProtectedOperation(db: IDBDatabase, scope: Scope, raw: string): Promise<Failure | { status: 'prepared' | 'verified_repeat' }>
export function readProtectedOperation(db: IDBDatabase, scope: Scope): Promise<ReadResult>
export function resumeProtectedOperation(db: IDBDatabase, scope: Scope, transport: (raw: string) => Promise<unknown>): Promise<Failure | Absent | { status: 'committed' }>
