import type { TimerStatus } from '../wakeLock'

/** Only numeric state already presented by the open timer, never a recipe or journal record. */
export type BrewStatusSnapshot = {
  status: TimerStatus
  elapsed: number
  total: number
  stepEnd: number | undefined
  canRead: boolean
  durationUnconfirmed: boolean
}

type ReadStatus = 'idle' | 'running' | 'paused' | 'finished' | 'unavailable' | 'duration_unconfirmed'
type BrewStatus = {
  status: ReadStatus
  elapsedSeconds: number | null
  planRemainingSeconds: number | null
  stepRemainingSeconds: number | null
}

const unknownTime = (status: ReadStatus): BrewStatus => ({
  status, elapsedSeconds: null, planRemainingSeconds: null, stepRemainingSeconds: null,
})

const validTime = (value: number | undefined): value is number =>
  typeof value === 'number' && value >= 0 && Number.isSafeInteger(Math.ceil(value))

export function summarizeBrewStatus(snapshot: BrewStatusSnapshot): BrewStatus {
  if (!snapshot.canRead) return unknownTime('unavailable')
  if (snapshot.durationUnconfirmed) return unknownTime('duration_unconfirmed')
  if (!validTime(snapshot.elapsed) || !validTime(snapshot.total) || snapshot.total === 0)
    return unknownTime('unavailable')

  const status: ReadStatus = {idle:'idle', run:'running', pause:'paused', done:'finished'}[snapshot.status] as ReadStatus
  return {
    status,
    elapsedSeconds: Math.floor(snapshot.elapsed),
    // A plan countdown is not a measurement of extraction or remaining drain.
    planRemainingSeconds: status === 'finished' ? null : Math.ceil(Math.max(0, snapshot.total - snapshot.elapsed)),
    stepRemainingSeconds: status === 'finished' || !validTime(snapshot.stepEnd)
      ? null : Math.ceil(Math.max(0, snapshot.stepEnd - snapshot.elapsed)),
  }
}

export const brewStatusToolName = 'brewmate_timer_status'

export type BrewStatusTool = {
  name: string
  title: string
  description: string
  inputSchema: object
  outputSchema: object
  annotations: { readOnlyHint: true; untrustedContentHint: false }
  execute(input: unknown, options?: { signal?: AbortSignal }): Promise<BrewStatus>
}

/** Narrow early-preview interface; no global augmentation or fake polyfill. */
export type WebMcpContext = {
  registerTool(tool: BrewStatusTool, options: {signal: AbortSignal}): void | Promise<void>
}

export const webMcpBuildEnabled = (): boolean => import.meta.env.VITE_BM_WEBMCP === '1'

export function getWebMcpContext(): WebMcpContext | undefined {
  if (!webMcpBuildEnabled() || typeof window === 'undefined' || typeof document === 'undefined'
      || !window.isSecureContext || window.top !== window) return
  try {
    const context = (document as Document & { readonly modelContext?: WebMcpContext }).modelContext
    if (typeof context?.registerTool === 'function') return context
  } catch {
    // Unsupported or policy-blocked browsers continue without the experiment.
  }
}

export function registerBrewStatusTool(
  context: WebMcpContext,
  read: () => BrewStatusSnapshot,
  isAllowed: () => boolean,
  onFailure: () => void,
): () => void {
  const lifecycle = new AbortController()
  const secondsSchema = {type:['integer','null'], minimum:0}
  const tool: BrewStatusTool = {
    name: brewStatusToolName,
    title: 'Состояние таймера BrewMate',
    description: 'Read the open BrewMate timer only: status, elapsed seconds, and plan/step countdown. Zero planned seconds does not mean brewing has finished. Null means unavailable or uncertain. No controls or journal.',
    inputSchema: {type:'object', properties:{}, additionalProperties:false},
    outputSchema: {
      type:'object', additionalProperties:false,
      required:['status','elapsedSeconds','planRemainingSeconds','stepRemainingSeconds'],
      properties: {
        status:{type:'string', enum:['idle','running','paused','finished','unavailable','duration_unconfirmed']},
        elapsedSeconds:secondsSchema, planRemainingSeconds:secondsSchema, stepRemainingSeconds:secondsSchema,
      },
    },
    annotations: {readOnlyHint:true, untrustedContentHint:false},
    async execute(input, options) {
      // Registration cleanup alone is not a permission check for a retained callback.
      if (lifecycle.signal.aborted || options?.signal?.aborted || !isAllowed())
        throw new DOMException('Timer access not available', 'AbortError')
      if (!input || typeof input !== 'object' || Array.isArray(input) ||
          (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null) ||
          Reflect.ownKeys(input).length !== 0)
        throw new TypeError('Expected an empty object')
      return summarizeBrewStatus(read())
    },
  }
  const fail = () => {
    if (lifecycle.signal.aborted) return
    lifecycle.abort()
    onFailure()
  }
  try {
    void Promise.resolve(context.registerTool(tool, {signal:lifecycle.signal})).catch(fail)
  } catch {
    fail()
  }
  return () => lifecycle.abort()
}
