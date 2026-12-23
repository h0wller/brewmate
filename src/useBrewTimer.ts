import type { WaterSnapshot } from './water/profiles'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Recipe, WeightSample, WeightSampleReading } from './types'
import { downsample, flowRateAt, recordSample } from './brewlog/curve'
import { appendLiveReading, beginLiveReceiptEpoch, breakLiveTrace, createLiveTrace, copyLiveTrace, liveTraceStatus, noLiveReading, LIVE_MAX_GAP_MS } from './brewlog/liveTrace'
import {
  beginActiveBrewSession,
  brewPlanWitness,
  inspectBrewPlan,
  type BrewPlanInspection,
  clearActiveBrewSession,
  projectActiveBrewSession,
  saveActiveBrewSession,
} from './brewlog/activeSession'
import { needsWakeLock, type TimerStatus } from './wakeLock'
import { protectsBrewTimerSession, setBrewTimerActivity } from './pwa/timerActivity'
import { reportStorageError } from './storageError'
import { uid } from './storage'
import { stableJson } from './sync/merge'
import { holdBrewSessionLock } from './brewlog/activeSessionLock'

export const fmt = (s: number) =>
  `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

let audio: AudioContext | null = null
export function beep(times = 1) {
  const AC = window.AudioContext || (window as any).webkitAudioContext
  if (!AC) return
  audio ??= new AC()
  if (audio.state === 'suspended') audio.resume()
  for (let i = 0; i < times; i++) {
    const t = audio.currentTime + i * 0.3
    const o = audio.createOscillator()
    const g = audio.createGain()
    o.type = 'sine'; o.frequency.value = 880
    o.connect(g); g.connect(audio.destination)
    g.gain.setValueAtTime(0.001, t)
    g.gain.exponentialRampToValueAtTime(0.4, t + 0.02)
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.25)
    o.start(t); o.stop(t + 0.3)
  }
}

export function useBrewTimer(recipe: Recipe) {
  const total = recipe.steps.reduce((s, x) => s + x.duration, 0)
  // The end of the last timed step does not say when the coffee finished draining.
  const manualFinish = recipe.method === 'hario-switch' || recipe.method === 'v60'
  const [storage] = useState<Storage | null>(() => {
    try { return typeof window === 'undefined' ? null : window.localStorage }
    catch { return null }
  })
  const [lockState, setLockState] = useState<'pending' | 'acquired' | 'busy' | 'unsupported' | 'error'>('pending')
  const [restored, setRestored] = useState(false)
  const currentWitness = brewPlanWitness(recipe)
  const originalWitness = useRef<string | null>(null)
  const [boundWitness, setBoundWitness] = useState<string | null>(null)
  const [blockedDraft, setBlockedDraft] = useState<Extract<BrewPlanInspection, {kind:'blocked'}> | null>(null)
  const [status, setStatus] = useState<TimerStatus>('idle')
  const statusRef = useRef<TimerStatus>('idle')
  const [elapsed, setElapsed] = useState(0)
  const [entryId, setEntryId] = useState<string>()
  const pendingRecord = useRef<{ entryId: string; elapsed: number } | null>(null)
  const timerActivityOwner = useRef<object>({})
  const transitionStatus = useCallback((next: TimerStatus) => {
    statusRef.current = next
    setStatus(next)
    setBrewTimerActivity(timerActivityOwner.current, protectsBrewTimerSession(next))
  }, [])

  useEffect(() => {
    setBrewTimerActivity(timerActivityOwner.current, protectsBrewTimerSession(status))
  }, [status])
  useEffect(() => () => setBrewTimerActivity(timerActivityOwner.current, false), [])

  const [liveG, setLiveGState] = useState<number | null>(null)
  const [flow, setFlow] = useState<number | null>(null) // скорость вливания, г/с
  /* актуальный вес для таймера: интервал читает его из ref, а не из замыкания */
  const liveRef = useRef<WeightSampleReading | null>(null)
  const water = useRef<WaterSnapshot | undefined>(undefined)
  const samples = useRef<WeightSample[]>([])
  const liveTrace = useRef(createLiveTrace())
  const [liveSnapshot, setLiveSnapshot] = useState(() => ({ trace: createLiveTrace(), current: noLiveReading }))
  const base = useRef(0)
  const startAt = useRef(0)
  const lastPersistAt = useRef(0)
  const lastObservedWall = useRef(0)
  // Notice clock correction at the receipt boundary as well as polling; a
  // notification can arrive before the next 200ms timer observation.
  const lastLiveWall = useRef(0)
  const lastObservedElapsed = useRef(0)
  const prevStep = useRef(-1)
  const clearLive = useCallback(() => {
    breakLiveTrace(liveTrace.current)
    setLiveSnapshot(previous => previous.current.fresh || previous.trace.open
      ? { trace: { ...previous.trace, open: false }, current: noLiveReading } : previous)
    liveRef.current = null
    setLiveGState(null)
    setFlow(null)
  }, [])

  const reconcileLiveClock = useCallback((now: number, receipt?: number) => {
    const previous = Math.max(lastObservedWall.current, lastLiveWall.current)
    lastLiveWall.current = now
    if (now >= previous) return
    // Keep elapsed time and earlier actual samples intact, even if a
    // notification arrived between the last two timer ticks. A fresh epoch
    // retains the true (possibly lower) wall receipt timestamp, with no join.
    base.current = Math.max(lastObservedElapsed.current,
      liveTrace.current.segments.at(-1)?.at(-1)?.t ?? 0,
      samples.current.at(-1)?.t ?? 0)
    startAt.current = receipt ?? now
    lastObservedWall.current = now
    beginLiveReceiptEpoch(liveTrace.current)
    clearLive()
  }, [clearLive])

  const setLiveReading = useCallback((reading: WeightSampleReading | null) => {
    if (!manualFinish) {
      liveRef.current = reading
      setLiveGState(reading?.g ?? null)
      return
    }
    if (!reading) { clearLive(); return }
    const now = Date.now()
    const receipt = reading.evidence?.receivedAtMs
    const freshReceipt = receipt !== undefined && Number.isSafeInteger(receipt) && receipt <= now && now - receipt <= LIVE_MAX_GAP_MS
    if (statusRef.current === 'run') reconcileLiveClock(now, freshReceipt ? receipt : undefined)
    if (!freshReceipt) { clearLive(); return }
    if (statusRef.current === 'run') {
      // Only the receipt time advances the fact chart, never timer polling.
      const t = receipt < startAt.current ? -1 : base.current + (receipt - startAt.current) / 1000
      const accepted = appendLiveReading(liveTrace.current, reading, t, now)
      // Preserve the saved curve's cadence and evidence without recording the same
      // receipt repeatedly at unrelated timer ticks.
      if (accepted) recordSample(samples.current, t, reading)
      const observed = liveTraceStatus(liveTrace.current, now)
      if (!observed.fresh) { clearLive(); return }
      if (accepted) setLiveSnapshot({ trace: copyLiveTrace(liveTrace.current), current: observed })
      setFlow(observed.rate)
    }
    liveRef.current = reading
    setLiveGState(reading.g)
  }, [clearLive, manualFinish, reconcileLiveClock])


  // A backwards wall-clock jump must not erase already observed brew time.
  // Re-anchor the live run at the last observation; unobserved time during
  // the correction is unknown. Keep existing forward/cold-start semantics.
  const elapsedAt = useCallback((now: number) => {
    if (manualFinish) reconcileLiveClock(now)
    else if (now < lastObservedWall.current) {
      base.current = lastObservedElapsed.current
      startAt.current = now
    }
    const observed = Math.max(lastObservedElapsed.current, base.current + Math.max(0, now - startAt.current) / 1000)
    const next = manualFinish ? observed : Math.min(total, observed)
    lastObservedWall.current = now
    lastObservedElapsed.current = next
    return next
  }, [manualFinish, total, reconcileLiveClock])

  const persistSession = useCallback((nextStatus: 'run' | 'pause' | 'done', nextElapsed: number, entryId?: string) => {
    const savedAt = Date.now()
    if (!storage) {
      reportStorageError('brewmate.active-brew.v1', new Error('Локальное хранилище недоступно'))
      return false
    }
    if (originalWitness.current !== currentWitness) return false
    const inspection = inspectBrewPlan(storage, recipe.id, currentWitness)
    if (inspection.kind === 'blocked') { setBlockedDraft(inspection); return false }
    const saved = saveActiveBrewSession(storage, {
      recipeId: recipe.id,
      planWitness: currentWitness,
      status: nextStatus,
      entryId,
      waterSnapshot: water.current,
      elapsed: Math.max(0, nextElapsed),
      savedAt,
      samples: downsample(samples.current),
    })
    lastPersistAt.current = savedAt
    return saved
  }, [recipe.id, storage, currentWitness])

  const clearSession = useCallback(() => {
    if (!storage) {
      reportStorageError('brewmate.active-brew.v1', new Error('Локальное хранилище недоступно'))
      return false
    }
    return clearActiveBrewSession(storage, recipe.id)
  }, [recipe.id, storage])

  /* A recipe draft is read only after this tab owns the recipe's cross-tab lock. */
  useEffect(() => {
    const restore = () => {
      if (!storage) return
      const inspection = inspectBrewPlan(storage, recipe.id, currentWitness)
      if (inspection.kind === 'blocked') {
        setBlockedDraft(inspection)
        transitionStatus('idle')
        return
      }
      const session = inspection.kind === 'match' ? projectActiveBrewSession(inspection.session, total, Date.now(), manualFinish) : null
      if (!session) return
      originalWitness.current = currentWitness
      setBoundWitness(currentWitness)
      setBlockedDraft(null)
      water.current = session.waterSnapshot
      samples.current = session.samples
      base.current = session.elapsed
      lastObservedElapsed.current = session.elapsed
      setRestored(true)
      statusRef.current = session.status
      setStatus(session.status)
      setElapsed(session.elapsed)
      if (session.entryId) {
        pendingRecord.current = { entryId: session.entryId, elapsed: session.elapsed }
        setEntryId(session.entryId)
      }
      // An already durable completed record needs no rewrite on recovery:
      // retain its original bytes while checking the competing journal row.
      if (!session.entryId) persistSession(session.status, session.elapsed)
    }

    if (typeof navigator === 'undefined' || !('locks' in navigator) || !navigator.locks) {
      setLockState('unsupported')
      restore()
      return
    }

    return holdBrewSessionLock(
      navigator.locks,
      recipe.id,
      state => {
        setLockState(state)
        if (state === 'acquired') restore()
      },
      () => setLockState('error'),
    )
  }, [manualFinish, persistSession, recipe.id, storage, total, currentWitness, transitionStatus])

  const bounds = useMemo(
    () => recipe.steps.reduce<number[]>((acc, st) => [...acc, (acc.at(-1) ?? 0) + st.duration], []),
    [recipe],
  )

  const lockAllowsControl = lockState === 'acquired' || lockState === 'unsupported'
  const canControl = lockAllowsControl && !blockedDraft &&
    (!boundWitness || boundWitness === currentWitness)
  const idx = bounds.findIndex(b => elapsed < b)
  const stepIndex = idx === -1 ? bounds.length - 1 : idx

  useEffect(() => {
    if (status !== 'run' || !canControl) return
    const id = setInterval(() => {
      if (pendingRecord.current) return
      const now = Date.now()
      const clockRolledBack = now < (manualFinish ? Math.max(lastObservedWall.current, lastLiveWall.current) : lastObservedWall.current)
      const wasBeforePlanEnd = lastObservedElapsed.current < total
      const e = elapsedAt(now)
      const reading = liveRef.current
      const receipt = reading?.evidence?.receivedAtMs
      if (manualFinish) {
        if (clockRolledBack || receipt === undefined || receipt > now || now - receipt > LIVE_MAX_GAP_MS) clearLive()
      } else if (reading !== null) {
        recordSample(samples.current, e, reading)
        setFlow(flowRateAt(samples.current, e))
      } else {
        setFlow(null)
      }
      if (!manualFinish && e >= total) {
        setElapsed(total)
        base.current = total
        persistSession('done', total)
        transitionStatus('done')
        beep(3)
      } else {
        if (manualFinish && wasBeforePlanEnd && e >= total) beep(3)
        setElapsed(e)
        if (clockRolledBack || now < lastPersistAt.current || now - lastPersistAt.current >= 1000) persistSession('run', e)
      }
    }, 200)
    return () => clearInterval(id)
  }, [status, total, elapsedAt, manualFinish, persistSession, transitionStatus, clearLive, canControl])

  /* Экран не гаснет, пока таймер идёт. Браузер отпускает блокировку,
     когда вкладка скрыта, поэтому берём её заново на visibilitychange. */
  useEffect(() => {
    if (!('wakeLock' in navigator)) return
    let sentinel: WakeLockSentinel | null = null
    let cancelled = false

    const acquire = async () => {
      if (cancelled || !needsWakeLock(status, document.visibilityState)) return
      if (sentinel && !sentinel.released) return
      try {
        const s = await navigator.wakeLock.request('screen')
        // эффект мог закончиться или блокировка уже взята параллельным вызовом, пока ждали ответ
        if (cancelled || (sentinel && !sentinel.released)) {
          s.release().catch(() => {})
          return
        }
        sentinel = s
      } catch {
        // не все браузеры поддерживают, а экономия заряда может быть запретом — таймер работает и так
      }
    }

    void acquire()
    document.addEventListener('visibilitychange', acquire)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', acquire)
      sentinel?.release().catch(() => {})
    }
  }, [status])

  useEffect(() => {
    if (stepIndex !== prevStep.current) {
      if (prevStep.current >= 0 && status === 'run') beep(2)
      prevStep.current = stepIndex
    }
  }, [stepIndex, status])

  const start = (selectedWater?: WaterSnapshot) => {
    if (!canControl) return
    if (storage) {
      const inspection = inspectBrewPlan(storage, recipe.id, currentWitness)
      if (inspection.kind !== 'none') {
        setBlockedDraft(inspection.kind === 'blocked' ? inspection : {kind:'blocked',reason:'unreadable'})
        return
      }
    }
    originalWitness.current = currentWitness
    setBoundWitness(currentWitness)
    base.current = 0
    samples.current = []
    liveTrace.current = createLiveTrace()
    if (manualFinish) {
      clearLive()
      setLiveSnapshot({ trace: createLiveTrace(), current: noLiveReading })
    }
    setElapsed(0)
    setRestored(false)
    prevStep.current = -1
    startAt.current = Date.now()
    lastObservedWall.current = startAt.current
    lastLiveWall.current = startAt.current
    lastObservedElapsed.current = 0
    if (storage) {
      const savedAt = Date.now()
      const result = beginActiveBrewSession(storage, {
        recipeId: recipe.id,
        planWitness: currentWitness,
        status: 'run',
        waterSnapshot: selectedWater,
        elapsed: 0,
        savedAt,
        samples: [],
      })
      lastPersistAt.current = savedAt
      // If removal failed, preserve the old draft and don't start a session
      // that could later be mistaken for it. A failed new write is safe here:
      // the previous draft has already been removed and StorageWarning is shown.
      if (!result.cleared) return
    } else {
      reportStorageError('brewmate.active-brew.v1', new Error('Локальное хранилище недоступно'))
    }
    water.current = selectedWater
    transitionStatus('run')
    beep(1)
  }

  const pause = () => {
    if (!canControl) return
    const pausedAt = Date.now()
    const pausedElapsed = elapsedAt(pausedAt)
    base.current = pausedElapsed
    setElapsed(pausedElapsed)
    persistSession('pause', pausedElapsed)
    if (manualFinish) clearLive()
    transitionStatus('pause')
  }

  const resume = () => {
    if (!canControl) return
    const resumedAt = Date.now()
    if (manualFinish) {
      reconcileLiveClock(resumedAt)
      clearLive()
    }
    startAt.current = resumedAt
    lastObservedWall.current = resumedAt
    lastObservedElapsed.current = base.current
    persistSession('run', base.current)
    transitionStatus('run')
  }

  const finish = () => {
    if (!canControl || !manualFinish || status !== 'run') return
    const actualElapsed = elapsedAt(Date.now())
    base.current = actualElapsed
    setElapsed(actualElapsed)
    persistSession('done', actualElapsed)
    clearLive()
    transitionStatus('done')
  }

  // The journal can only be written after its stable ID and elapsed time are durable.
  const prepareRecord = () => {
    if (!canControl || status === 'idle') return null
    if (pendingRecord.current) {
      // A retry must reuse the durable record witness, not a replaced or missing draft.
      const inspection = storage ? inspectBrewPlan(storage, recipe.id, currentWitness) : null
      if (inspection?.kind !== 'match' || inspection.session.entryId !== pendingRecord.current.entryId ||
          inspection.session.elapsed !== pendingRecord.current.elapsed ||
          stableJson(inspection.session.samples) !== stableJson(downsample(samples.current)) ||
          stableJson(inspection.session.waterSnapshot) !== stableJson(water.current)) {
        if (inspection?.kind === 'blocked') setBlockedDraft(inspection)
        return null
      }
      return pendingRecord.current
    }
    const actualElapsed = status === 'run' ? elapsedAt(Date.now()) : base.current
    const record = { entryId: uid(), elapsed: actualElapsed }
    if (!persistSession('done', record.elapsed, record.entryId)) return null
    pendingRecord.current = record
    setEntryId(record.entryId)
    base.current = record.elapsed
    setElapsed(record.elapsed)
    clearLive()
    transitionStatus('done')
    return record
  }

  const reset = (discardUnproven = false) => {
    if ((!canControl && !(discardUnproven && lockAllowsControl && blockedDraft)) || !clearSession()) return false
    originalWitness.current = null
    setBoundWitness(null)
    setBlockedDraft(null)
    base.current = 0
    lastObservedElapsed.current = 0
    samples.current = []
    liveTrace.current = createLiveTrace()
    if (manualFinish) {
      clearLive()
      setLiveSnapshot({ trace: createLiveTrace(), current: noLiveReading })
    }
    setElapsed(0)
    setRestored(false)
    water.current = undefined
    pendingRecord.current = null
    setEntryId(undefined)
    transitionStatus('idle')
    return true
  }

  return {
    status, elapsed, total, stepIndex,
    liveG, setLiveReading, flow, liveTrace: liveSnapshot.trace, liveStatus: liveSnapshot.current, restored, lockState, canControl, blockedDraft, lockAllowsControl,
    /* кривая веса за текущий пролив (пусто, если весов не было) */
    getWater: () => water.current,
    getCurve: () => downsample(samples.current),
    start, pause, resume, finish, reset: () => reset(), discardBlockedDraft: () => reset(true), entryId, prepareRecord,
  }
}
