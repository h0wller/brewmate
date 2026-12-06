import type { R2SessionState } from './difluidR2Session'
export type R2ConnectionState = R2SessionState | { kind: 'ready' } | { kind: 'disconnected' }
export interface R2Connection {
  readonly model: string
  readonly firmware: string
  getState: () => R2ConnectionState
  arm: () => Promise<R2ConnectionState>
  disconnect: () => void
}
export interface R2ConnectOptions {
  signal?: AbortSignal
  onChange?: (state: R2ConnectionState) => void
}
export const r2BluetoothSupported = () => false
export async function connectR2(_options: R2ConnectOptions = {}): Promise<R2Connection> {
  throw new Error('not implemented')
}
