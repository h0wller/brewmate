import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import type { BrewLog, GrinderProfile } from './types'
import { NumField } from './NumField'
import { findGrinder } from './grinders/catalog'
import { sameGrinderProfile } from './grinders/grind'
import { getGrinderScale } from './grinders/presets'
import { GRINDER_KEY, settingFor as profileSettingFor } from './grinders/profile'
import { initialActualSetting, parseActualSetting, settingAfterSizeChange, type SettingTransition, type SettingSource } from './grind/setting'
import { tasteForGrindLog } from './brewlog/taste'
import { flowSignal } from './grind/flow'
import { GRIND_SIZES, isGrindSize, SIZE_LABEL } from './grinders/size'
import './grindSetup.css'
import type { GrindSize } from './grinders/size'
import { COINS, computeSieveCalibrationFactor, detectCoinCircle, particleAreaLimits, segment, summarize } from './grind/analyze'
import type { Circle, GrindStats, Segmentation } from './grind/analyze'
import { adviseGrind, VERDICT_TEXT } from './grind/advise'
import type { Taste } from './grind/advise'
import { fitCurve } from './grind/curve'
import { activeCalibrationFactor, confirmedGrindProfile, confirmedSieveReferences, curvePoints, photoProfileFor, sameGrindWitness, sieveReferences } from './grind/store'
import type { GrindCheck, GrindProfileWitness, PhotoGrindProfile } from './grind/store'
import { uid } from './storage'
import { AIError, loadAIConfig } from './ai/client'
import { askGrindOpinion, ISSUE_TEXT, opinionAgrees } from './ai/grind'
import type { GrindOpinion } from './ai/grind'
import { imageDataToJpeg } from './ai/image'
import { SIEVE_REFERENCES } from './grind/target'
import type { SieveBracket } from './grind/target'
import { GrindHistory } from './grind/GrindHistory'
import { SieveMass } from './grind/SieveMass'

const MAX_SIDE = 1600
const TASTE_LABEL = { sour: 'Кисло', bitter: 'Горько', ok: 'Нормально' } as const
type Step = 'setup' | 'mark' | 'result'
type AnalysisMode = 'photo' | 'sieve' | 'mass'

/* Подставляем только то, что пользователь сам ввёл: настройку из записи журнала или свою калибровку.
   Заводские ориентиры («≈», таблица не подтверждена источниками) как «текущую настройку» не подставляем. */
function defaultSettingForSize(profile: GrinderProfile, size: GrindSize, logSetting?: string): SettingTransition {
  if (!profile.grinder) return { setting: null, source: 'none' }
  return initialActualSetting(logSetting, profileSettingFor(profile, size), getGrinderScale(profile.grinder?.id))
}

// BrewLog records have a physical-profile anchor, but no snapshot of RedClix.
// A C40 log therefore cannot prove the same scale, even with the same UUID.
function trustedJournalSetting(profile: GrinderProfile, raw: string | null | undefined, log?: BrewLog): number | null {
  if (raw === undefined || !log || !sameGrinderProfile(log.grind?.grinder, profile.grinder)) return null
  if (findGrinder(profile.grinder?.id)?.id === 'comandante-c40' || profile.redClix === true) return null
  return parseActualSetting(log.grind?.setting, getGrinderScale(profile.grinder?.id))
}

async function loadToCanvas(file: File, canvas: HTMLCanvasElement): Promise<void> {
  let src: CanvasImageSource & { width: number; height: number }
  let revoke = ''
  try {
    src = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    const url = URL.createObjectURL(file); revoke = url
    src = await new Promise<HTMLImageElement>((ok, fail) => {
      const im = new Image(); im.onload = () => ok(im); im.onerror = () => fail(new Error('image')); im.src = url
    })
  }
  const k = Math.min(1, MAX_SIDE / Math.max(src.width, src.height))
  canvas.width = Math.round(src.width * k); canvas.height = Math.round(src.height * k)
  canvas.getContext('2d', { willReadFrequently: true })!.drawImage(src, 0, 0, canvas.width, canvas.height)
  if (revoke) URL.revokeObjectURL(revoke)
}

export function GrindHelp({ profile, confirmedProfileRaw, log, checks, onAddCheck, onDeleteCheck, onBack, onOpenGrinder }: {
  profile: GrinderProfile
  confirmedProfileRaw: string | null | undefined
  log?: BrewLog
  checks: GrindCheck[]
  onAddCheck: (c: GrindCheck) => boolean | void
  onDeleteCheck: (id: string) => void
  onBack: () => void
  onOpenGrinder: () => void
}) {
  const initialSize: GrindSize = log?.grind?.size ?? 'medium'
  const [step, setStep] = useState<Step>('setup')
  const [mode, setMode] = useState<AnalysisMode>('photo')
  const [sieveBracket, setSieveBracket] = useState<SieveBracket>('600-900')
  const [rawStats, setRawStats] = useState<GrindStats | null>(null)
  const [calibrationFactor, setCalibrationFactor] = useState<number | null>(null)
  const [size, setSize] = useState<GrindSize>(initialSize)
  const [initialProfileRaw] = useState(confirmedProfileRaw)
  const [initialSetting] = useState<SettingTransition>(() => {
    if (!log) return defaultSettingForSize(profile, initialSize)
    const actual = trustedJournalSetting(profile, confirmedProfileRaw, log)
    return { setting: actual, source: actual === null ? 'none' : 'log' }
  })
  const [setting, setSetting] = useState<number | null>(initialSetting.setting)
  const settingSource = useRef<SettingSource>(initialSetting.source)
  const [linkJournal, setLinkJournal] = useState(initialSetting.source === 'log')
  const linkedLog = linkJournal && trustedJournalSetting(profile, confirmedProfileRaw, log) === setting ? log : undefined
  const [taste, setTaste] = useState<Taste | undefined>(() => tasteForGrindLog(linkedLog))
  const flow = useMemo(() => (linkedLog ? flowSignal(linkedLog) : undefined), [linkedLog])
  const journalNeedsSetting = !!log && setting === null
  const [coinId, setCoinId] = useState<string>('rub2')
  const [coinCircle, setCoinCircle] = useState<Circle | null>(null)
  const [dragMode, setDragMode] = useState<'move' | 'resize' | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [stats, setStats] = useState<GrindStats | null>(null)
  const [seg, setSeg] = useState<Segmentation | null>(null)
  const [pxPerMm, setPxPerMm] = useState(0)
  const [maxRadius, setMaxRadius] = useState(300)
  const [saved, setSaved] = useState(false)
  const [sieveSaved, setSieveSaved] = useState(false)
  const [photoProfile, setPhotoProfile] = useState<PhotoGrindProfile | undefined>(() => photoProfileFor(profile.grinder?.id, initialSize))
  const [opinion, setOpinion] = useState<GrindOpinion | null>(null)
  const [asking, setAsking] = useState(false)
  const [aiErr, setAiErr] = useState('')
  const canvas = useRef<HTMLCanvasElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const original = useRef<ImageData | null>(null)
  const [photoContext, setPhotoContext] = useState<{ raw: string | null | undefined; model?: string; witness?: GrindProfileWitness }>()
  const [resultCalibrated, setResultCalibrated] = useState(false)
  const [, refreshProfileWitness] = useState(0)

  // Do not adopt another tab's profile or write anything here: only refresh
  // the read-only witness so an already displayed result loses stale advice.
  useEffect(() => {
    const refresh = () => refreshProfileWitness(value => value + 1)
    const onStorage = (event: StorageEvent) => {
      if (event.key === GRINDER_KEY || event.key === null) refresh()
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener('focus', refresh)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  const grinderId = profile.grinder?.id
  const grinderScale = getGrinderScale(grinderId)
  const witness = useMemo(() => confirmedProfileRaw === undefined ? undefined : confirmedGrindProfile(profile), [profile, confirmedProfileRaw])
  const modelName = profile.grinder
    ? (findGrinder(profile.grinder.id)?.label ?? profile.grinder.label ?? profile.grinder.id) : undefined
  const grinderName = witness ? `${witness.label} · ${modelName}` : modelName

  const ownReferences = useMemo(() => confirmedSieveReferences(checks, witness), [checks, witness])
  const activeFactor = activeCalibrationFactor(checks, witness)
  // While viewing a photo, the measured D50 uses its captured correction,
  // even if another tab changed the active sieve references after capture.
  const curveFactor = mode === 'photo' && calibrationFactor !== null ? calibrationFactor : activeFactor
  const curve = useMemo(() => fitCurve(curvePoints(checks, witness, curveFactor)), [checks, witness, curveFactor])
  const hasSieveCalibration = ownReferences.length > 0
  const savedSieveReferences = useMemo(() => sieveReferences(checks)
    .filter(c => !grinderId || c.grinderId === grinderId), [checks, grinderId])
  const historicalCount = checks.filter(c => !sameGrindWitness(c.grinderProfile, witness)).length

  const samePhotoProfile = () => {
    const context = photoContext
    return !!context && context.model === grinderId && context.raw === confirmedProfileRaw &&
      ((!context.witness && !witness) || sameGrindWitness(context.witness, witness))
  }
  const profileStillCurrent = () => {
    if (!samePhotoProfile()) return false
    // An unreadable profile may still have unbound historical observations; it
    // must not supply a confirmed physical witness or automatic correction.
    if (confirmedProfileRaw === undefined) return witness === undefined
    try { return localStorage.getItem(GRINDER_KEY) === confirmedProfileRaw }
    catch { return false }
  }
  const changedProfile = () => setErr('Профиль кофемолки изменился. Вернись к настройке и пересними.')

  const pickSize = (nextSize: GrindSize) => {
    setSize(nextSize)
    setSieveSaved(false)
    setPhotoProfile(photoProfileFor(profile.grinder?.id, nextSize))
    const nextCalibration = log ? null : defaultSettingForSize(profile, nextSize).setting
    const next = settingAfterSizeChange(setting, settingSource.current, nextCalibration)
    settingSource.current = next.source
    setSetting(next.setting)
  }

  const resultProfileCurrent = stats !== null && profileStillCurrent()
  const advice = useMemo(() => stats ? adviseGrind({
    stats, size, taste, flow, curve: resultProfileCurrent ? curve : null,
    grinderId: resultProfileCurrent ? grinderId : undefined, redClix: profile.redClix,
    currentSetting: resultProfileCurrent ? setting ?? undefined : undefined,
    decimals: grinderScale?.decimals ?? (setting !== null && !Number.isInteger(setting) ? 1 : 0),
  }) : null, [stats, size, taste, flow, curve, grinderId, grinderScale, profile.redClix, setting, resultProfileCurrent])

  const repaint = useCallback(() => {
    const cv = canvas.current
    if (cv && original.current) cv.getContext('2d')!.putImageData(original.current, 0, 0)
  }, [])

  const draw = useCallback(() => {
    const cv = canvas.current; if (!cv || !cv.width) return
    const ctx = cv.getContext('2d')!
    const lw = Math.max(2, cv.width / 350)

    if (step === 'mark' && coinCircle) {
      const { cx, cy, r } = coinCircle
      // Затемняем внешний фон вокруг кольца для контраста
      ctx.save()
      ctx.strokeStyle = '#ff9f0a'
      ctx.lineWidth = lw * 1.5
      ctx.beginPath()
      ctx.arc(cx, cy, r, 0, Math.PI * 2)
      ctx.stroke()

      // Центральное перекрестие
      ctx.lineWidth = lw * 0.8
      ctx.beginPath()
      ctx.moveTo(cx - lw * 5, cy); ctx.lineTo(cx + lw * 5, cy)
      ctx.moveTo(cx, cy - lw * 5); ctx.lineTo(cx, cy + lw * 5)
      ctx.stroke()

      // Ручка изменения радиуса справа на ободке
      ctx.fillStyle = '#ff9f0a'
      ctx.beginPath()
      ctx.arc(cx + r, cy, lw * 4.2, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
    } else if (step === 'result' && seg) {
      // Отброшенные комки/горки рисуем жёлтым пунктиром, чтобы пользователь видел, что куча не сломала расчёт
      ctx.save()
      ctx.lineWidth = Math.max(1.5, lw * 0.8)
      ctx.strokeStyle = 'rgba(255, 159, 10, 0.65)'
      ctx.setLineDash([4, 4])
      for (const c of seg.clumps) {
        ctx.beginPath()
        ctx.arc(c.cx, c.cy, Math.max(4, Math.sqrt(c.area / Math.PI)), 0, Math.PI * 2)
        ctx.stroke()
      }
      ctx.restore()

      // Учтённые отдельные крупинки — зелёным
      ctx.lineWidth = Math.max(1.2, lw * 0.6)
      ctx.strokeStyle = '#30d158'
      for (const p of seg.particles) {
        ctx.beginPath()
        ctx.arc(p.cx, p.cy, Math.max(1.5, Math.sqrt(p.area / Math.PI)), 0, Math.PI * 2)
        ctx.stroke()
      }
    }
  }, [step, coinCircle, seg])

  useEffect(() => { if (step !== 'setup') { repaint(); draw() } }, [step, repaint, draw])

  const onFile = async (f?: File) => {
    if (!f) return
    if (initialProfileRaw !== confirmedProfileRaw) {
      setErr('Профиль кофемолки изменился. Открой помощь с помолом заново.')
      return
    }
    if (journalNeedsSetting) return
    setPhotoContext({ raw: confirmedProfileRaw, model: grinderId, witness })
    setErr(''); setBusy(true)
    try {
      const cv = canvas.current!
      await loadToCanvas(f, cv)
      setMaxRadius(Math.max(20, Math.round(Math.min(cv.width, cv.height) * 0.42)))
      const img = cv.getContext('2d')!.getImageData(0, 0, cv.width, cv.height)
      original.current = img
      // Автоматически находим монету на фото
      setCoinCircle(detectCoinCircle(img))
      setStats(null); setRawStats(null); setCalibrationFactor(null); setSeg(null); setSaved(false); setSieveSaved(false); setOpinion(null); setAiErr('')
      setStep('mark')
    } catch {
      setErr('Не удалось открыть фото. Попробуй снять ещё раз.')
    }
    setBusy(false)
  }

  const canvasCoords = (e: PointerEvent<HTMLCanvasElement>) => {
    const cv = e.currentTarget, rect = cv.getBoundingClientRect()
    return {
      x: ((e.clientX - rect.left) / rect.width) * cv.width,
      y: ((e.clientY - rect.top) / rect.height) * cv.height,
    }
  }

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (step !== 'mark' || !coinCircle) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const p = canvasCoords(e)
    const dist = Math.hypot(p.x - coinCircle.cx, p.y - coinCircle.cy)
    // Если нажали близко к ободку — меняем радиус, иначе двигаем центр кольца туда, куда нажали
    if (Math.abs(dist - coinCircle.r) < Math.max(28, coinCircle.r * 0.28)) {
      setDragMode('resize')
    } else {
      setDragMode('move')
      setCoinCircle({ ...coinCircle, cx: p.x, cy: p.y })
    }
  }

  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (step !== 'mark' || !dragMode || !coinCircle) return
    const cv = e.currentTarget
    const p = canvasCoords(e)
    if (dragMode === 'move') {
      setCoinCircle({
        ...coinCircle,
        cx: Math.max(20, Math.min(cv.width - 20, p.x)),
        cy: Math.max(20, Math.min(cv.height - 20, p.y)),
      })
    } else {
      const newR = Math.max(20, Math.min(Math.min(cv.width, cv.height) * 0.45, Math.hypot(p.x - coinCircle.cx, p.y - coinCircle.cy)))
      setCoinCircle({ ...coinCircle, r: Math.round(newR) })
    }
  }

  const onPointerUp = () => setDragMode(null)

  const measure = () => {
    const cv = canvas.current, img = original.current
    if (!cv || !img || !coinCircle) return
    if (!profileStillCurrent()) { changedProfile(); return }
    const coin = COINS.find(c => c.id === coinId)!
    const k = (coinCircle.r * 2) / coin.mm
    if (!(k > 0)) { setErr('Подгони кольцо под монету.'); return }
    setErr(''); setBusy(true)
    setTimeout(() => {
      const { minArea, maxArea } = particleAreaLimits(k)

      const s = segment(img, {
        exclude: [coinCircle],
        minArea,
        maxArea,
      })
      const raw = summarize(s, k, { calibrationFactor: 1 })
      setBusy(false)
      if (!raw) {
        setErr('Не нашёл отдельных крупинок. Рассыпь щепотку помола свободнее на белом листе.')
        return
      }
      const factor = mode === 'sieve'
        ? computeSieveCalibrationFactor(raw.d50, sieveBracket)
        : activeFactor
      if (factor === null) {
        setErr('Не удалось рассчитать поправку по этому фото. Проверь снимок и повтори измерение.')
        return
      }
      const st = mode === 'sieve' ? summarize(s, k, { calibrationFactor: factor }) : summarize(s, k, { calibrationFactor: activeFactor })
      if (!st) {
        setErr('Не удалось рассчитать откалиброванный размер частиц. Попробуй переснять.')
        return
      }
      setRawStats(mode === 'sieve' ? raw : null)
      setCalibrationFactor(mode === 'sieve' ? factor : activeFactor)
      setResultCalibrated(mode === 'photo' && hasSieveCalibration)
      setSeg(s); setStats(st); setPxPerMm(k); setSieveSaved(false); setErr(''); setStep('result')
    }, 30)
  }

  const save = () => {
    if (!stats || !advice || setting === null || calibrationFactor === null) return
    if (!profileStillCurrent()) { changedProfile(); return }
    const now = Date.now()
    const checkId = uid()
    const stored = onAddCheck({
      id: checkId, at: now, createdAt: now, updatedAt: now, source: 'photo', grinderId, ...(photoContext?.witness ? { grinderProfile: photoContext.witness } : {}), setting, size, taste, logId: linkedLog?.id,
      d10: Math.round(stats.d10), d50: Math.round(stats.d50), d90: Math.round(stats.d90), n: stats.n,
      /* Поправка этого снимка, а не текущая на момент сохранения: activeFactor мог измениться. */
      calibrationFactor, flags: stats.flags,
    })
    if (stored !== false) setSaved(true)
  }

  const saveSieveReference = () => {
    if (mode !== 'sieve' || !rawStats || !stats || calibrationFactor === null || journalNeedsSetting) return
    if (!profileStillCurrent()) { changedProfile(); return }
    const reference = SIEVE_REFERENCES[sieveBracket]
    const now = Date.now()
    const checkId = uid()
    const stored = onAddCheck({
      id: checkId, at: now, createdAt: now, updatedAt: now, source: 'sieve',
      ...(grinderId ? { grinderId } : {}),
      ...(photoContext?.witness ? { grinderProfile: photoContext.witness } : {}),
      ...(setting !== null ? { setting } : {}),
      size, sieveBracket, rawD50: Math.round(rawStats.d50), calibrationFactor,
      d10: Math.round(stats.d10), d50: reference.d50Um, d90: Math.round(stats.d90), n: rawStats.n,
      flags: rawStats.flags,
    })
    if (stored !== false) setSieveSaved(true)
  }

  const askAI = async () => {
    const img = original.current
    if (!img || !stats || !advice || asking) return
    setAsking(true); setAiErr('')
    try {
      const image = imageDataToJpeg(img)
      setOpinion(await askGrindOpinion(loadAIConfig(), image, {
        size, d10: Math.round(stats.d10), d50: Math.round(stats.d50), d90: Math.round(stats.d90), n: stats.n,
        ...(taste ? { taste } : {}),
      }))
    } catch (e) {
      setAiErr(e instanceof AIError ? e.message : 'Не удалось получить второе мнение. Попробуй ещё раз.')
    }
    setAsking(false)
  }

  const retake = () => { setPhotoContext(undefined); setResultCalibrated(false); setStep('setup'); setStats(null); setRawStats(null); setCalibrationFactor(null); setSeg(null); setSaved(false); setSieveSaved(false); setCoinCircle(null); setErr(''); setOpinion(null); setAiErr('') }

  return (
    <div className={step === 'setup' ? 'grind-check' : undefined}>
      <button type="button" className="back" onClick={onBack}>← Назад</button>
      <h1>Помощь с помолом</h1>
      {log && <p className="small grind-check-context">Из журнала: {log.title}</p>}
      {log?.grind?.setting && !linkedLog && <p className="small">Настройка из журнала: {log.grind.setting} (справочно). Введи текущую настройку вручную; новый замер не будет привязан к этой чашке.</p>}

      {step === 'setup' && (
        <div className="grind-setup">
          <div className="grind-setup-modes" role="group" aria-label="Режим анализа">
            <button type="button" className={'chip' + (mode === 'photo' ? ' on' : '')} aria-pressed={mode === 'photo'} onClick={() => { setMode('photo'); setErr('') }}>По фото</button>
            <button type="button" className={'chip' + (mode === 'sieve' ? ' on' : '')} aria-pressed={mode === 'sieve'} onClick={() => { setMode('sieve'); setErr('') }}>По ситам</button>
            <button type="button" className={'chip' + (mode === 'mass' ? ' on' : '')} aria-pressed={mode === 'mass'} onClick={() => { setMode('mass'); setErr('') }}>По массе</button>
          </div>

          <button type="button" className="grind-setup-grinder" onClick={onOpenGrinder}>
            <span>{grinderName ?? 'Выбрать кофемолку'}</span>
            {grinderName && <span className="grind-setup-change">Изменить</span>}
          </button>

          {mode === 'mass' ? <SieveMass grinder={grinderName} unit={grinderScale?.unit ?? (grinderId === 'eureka-drogheria' ? 'дел.' : 'по своей шкале')} initialSetting={setting} witness={witness}
            isCurrent={() => { try { return confirmedProfileRaw !== undefined && localStorage.getItem(GRINDER_KEY) === confirmedProfileRaw } catch { return false } }} /> : <>
          <div className="grind-setup-fields">
            {mode === 'photo' ? <label>Целевая крупность
              <select value={size} onChange={event => {
                if (isGrindSize(event.target.value)) pickSize(event.target.value)
              }}>
                {GRIND_SIZES.map(option => <option key={option} value={option}>{SIZE_LABEL[option]}</option>)}
              </select>
            </label> : <label>Фракция после сит
              <select value={sieveBracket} onChange={event => {
                setSieveBracket(event.target.value as SieveBracket)
                setSieveSaved(false)
              }}>
                <option value="under-600">&lt; 600 мкм</option>
                <option value="600-900">600–900 мкм</option>
                <option value="900-1400">900–1400 мкм</option>
                <option value="over-1400">&gt; 1400 мкм</option>
              </select>
            </label>}
            <label>Настройка кофемолки
              <span className="grind-setup-setting">
                <NumField value={setting} onValue={v => {
                  if (linkedLog && v !== setting) { setLinkJournal(false); setTaste(undefined) }
                  settingSource.current = 'user'; setSetting(v); setSieveSaved(false)
                }} decimal label="Настройка кофемолки" placeholder="Например, 5,5" />
                <span>{grinderScale?.unit ?? 'дел.'}</span>
              </span>
            </label>
          </div>

          <input ref={fileRef} type="file" accept="image/*" capture={mode === 'sieve' ? 'environment' : undefined} hidden
            onChange={e => { onFile(e.target.files?.[0]); e.target.value = '' }} />
          <button type="button" className="btn grind-setup-photo" disabled={busy || journalNeedsSetting} onClick={() => fileRef.current?.click()}>
            {mode === 'sieve' ? 'Сфотографировать фракцию' : 'Сфотографировать помол'}
          </button>
          {err && <div className="small" role="alert">{err}</div>}

          <details>
            <summary>{mode === 'photo' ? 'Вкус и подсказки' + (taste ? ' · ' + TASTE_LABEL[taste] : '') : 'Как подготовить фракцию'}</summary>
            <p className="small">{mode === 'sieve'
              ? 'Только выбранная фракция на белой бумаге. Положи рядом монету и сними сверху.'
              : 'Разложи щепотку на белой бумаге. Положи рядом монету и сними сверху.'}</p>
            {mode === 'photo' && <>
              <p className="small">Вкус прошлой чашки — необязательно. Он уточняет совет, но не меняет размер частиц на фото.</p>
              <div className="chips" role="group" aria-label="Вкус прошлой чашки">
                {(Object.keys(TASTE_LABEL) as Taste[]).map(t => (
                  <button type="button" key={t} className={'chip' + (taste === t ? ' on' : '')}
                    aria-pressed={taste === t} onClick={() => setTaste(taste === t ? undefined : t)}>{TASTE_LABEL[t]}</button>
                ))}
              </div>
            </>}
            <p className="small">Крупинки должны лежать отдельно, без горок и резкой тени. Настройка кофемолки связывает замер с её шкалой; размер частиц оценивается по фото.</p>
            {mode === 'sieve' && <p className="small">{SIEVE_REFERENCES[sieveBracket].label}. Условный ориентир D50 (не измерение): {SIEVE_REFERENCES[sieveBracket].d50Um} мкм.</p>}
            {mode === 'photo' && hasSieveCalibration && <p className="small">
              Применяется условная поправка по ситам (×{activeFactor.toFixed(2)}).
            </p>}
            {mode === 'photo' && photoProfile && <p className="small">
              Исторический ориентир по модели (физический профиль не подтверждён) · {SIZE_LABEL[size]}: {photoProfile.setting} {grinderScale?.unit ?? 'дел.'} ·
              замер при {photoProfile.measuredSetting} · D50 ≈ {photoProfile.d50} мкм · {new Date(photoProfile.updatedAt).toLocaleDateString('ru-RU')}.
              Справочно, не используется для калибровки или рецепта.
            </p>}
          </details>
          </>}
        </div>
      )}

      {step === 'setup' && mode !== 'mass' && <>
        {!witness && <p className="small">Физический профиль кофемолки не подтверждён. Новые замеры можно сохранить справочно; для обучения и поправки задайте личное имя профиля.</p>}
        {historicalCount > 0 && <p className="small">Справочно: {historicalCount} замеров без подтверждения этого физического профиля. Они остаются в истории и не участвуют в калибровке.</p>}
        <GrindHistory checks={checks} onDeleteCheck={onDeleteCheck} hasCurve={curve !== null} witness={witness} />
      </>}

      <canvas
        ref={canvas}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        style={{ width: '100%', borderRadius: 12, display: step === 'setup' ? 'none' : 'block', touchAction: 'none', marginTop: 8 }}
      />

      {step === 'mark' && coinCircle && (
        <>
          <div className="small">
            Перетащи оранжевое кольцо на монету и подгони его размер ползунком:
          </div>
          <div className="row" style={{ marginTop: 6 }}>
            <label>Размер кольца</label>
            <input
              type="range"
              min={20}
              max={maxRadius}
              value={Math.round(coinCircle.r)}
              onChange={e => setCoinCircle({ ...coinCircle, r: Number(e.target.value) })}
              style={{ flex: 1, padding: 0 }}
            />
          </div>
          <div className="chips">
            {COINS.map(c => (
              <button key={c.id} className={'chip' + (coinId === c.id ? ' on' : '')} onClick={() => setCoinId(c.id)}>{c.label}</button>
            ))}
          </div>
          {err && <div className="small" style={{ color: '#ff6961' }}>{err}</div>}
          <button className="btn" style={{ marginTop: 12 }} disabled={busy} onClick={measure}>
            {busy ? 'Считаю…' : 'Измерить помол'}
          </button>
          <button className="btn secondary" style={{ marginTop: 8 }} onClick={retake}>Переснять</button>
        </>
      )}

      {step === 'result' && !samePhotoProfile() && <>
        <p role="alert" className="small">Профиль кофемолки изменился. Этот снимок не относится к текущей настройке. Вернись к настройке и пересними.</p>
        <button className="btn secondary" onClick={retake}>Назад к настройке / переснять</button>
      </>}

      {step === 'result' && stats && samePhotoProfile() && (
        <>
          {mode === 'sieve' ? (
            <>
              <div className="card" style={{ marginTop: 12, display: 'block', cursor: 'default' }}>
                <b>Ситовая калибровка по фото</b>
                <div className="small" style={{ margin: '8px 0 0' }}>
                  Сырой замер камеры: ≈ {rawStats ? Math.round(rawStats.d50) : '—'} мкм (посчитано частиц: {rawStats?.n ?? 0}).
                </div>
                <div className="small" style={{ margin: '6px 0 0' }}>
                  Условный ориентир фракции ({SIEVE_REFERENCES[sieveBracket].label}): {SIEVE_REFERENCES[sieveBracket].d50Um} мкм
                  (модельный диапазон {SIEVE_REFERENCES[sieveBracket].minUm}–{SIEVE_REFERENCES[sieveBracket].maxUm} мкм, не измеренный D50).
                </div>
                <div className="small" style={{ margin: '6px 0 0' }}>
                  Поправка проекции камеры: ×{calibrationFactor?.toFixed(2) ?? '—'}.
                  Это эвристическая поправка к оптическому замеру, не лабораторная калибровка.
                </div>
                <div className="small" style={{ margin: '6px 0 0' }}>
                  После сохранения коэффициент будет объединяться с другими ситовыми референсами через медиану. Сохранится реальный результат фото, и условный ориентир.
                </div>
              </div>
              <button className="btn" style={{ marginTop: 8 }} disabled={!rawStats || calibrationFactor === null || sieveSaved || journalNeedsSetting} onClick={saveSieveReference}>
                {sieveSaved ? 'Ситовой референс сохранён' : '✅ Сохранить как ситовой референс'}
              </button>
              {err && <p role="alert" className="small">{err}</p>}
              {sieveSaved && <div className="small" role="status">Сохранён фото-замер, исходный D50 и коэффициент коррекции.</div>}
              <div className="card" style={{ display: 'block', cursor: 'default', marginTop: 12 }}>
                <b>Сохранённые ситовые референсы</b>
                {savedSieveReferences.length === 0
                  ? <div className="small">Пока нет сохранённых ситовых фотографий для этой кофемолки.</div>
                  : [...savedSieveReferences].sort((a, b) => b.at - a.at).map(c => (
                    <div key={c.id} className="row" style={{ marginTop: 8 }}>
                      <div className="grow">
                        <div>{c.sieveBracket ? SIEVE_REFERENCES[c.sieveBracket].label : 'Ситовая фракция'} · условный ориентир {c.d50} мкм (не измерение)</div>
                        <div className="meta">
                          {sameGrindWitness(c.grinderProfile, witness) ? 'Этот физический профиль' : 'Справочно · физический профиль другой или не подтверждён'} · Камера: {c.rawD50 ?? '—'} мкм · коэффициент ×{c.calibrationFactor?.toFixed(2) ?? '—'}
                          {c.setting !== undefined ? ` · настройка ${c.setting} ${grinderScale?.unit ?? ''}` : ' · без настройки кофемолки'}
                          {' · '}{new Date(c.at).toLocaleDateString('ru-RU')}
                        </div>
                      </div>
                      <button type="button" className="x" aria-label="Удалить ситовой референс"
                        onClick={() => { if (window.confirm('Удалить этот ситовой референс?')) onDeleteCheck(c.id) }}>×</button>
                    </div>
                  ))}
              </div>
              <button className="btn secondary" style={{ marginTop: 8 }} onClick={retake}>Назад к настройке / переснять</button>
              <div className="small">Масштаб: {pxPerMm.toFixed(1)} пикс/мм.</div>
            </>
          ) : advice && (
            <>
          <div className="card" style={{ marginTop: 12, display: 'block', cursor: 'default' }}>
            <div style={{ fontSize: 18, fontWeight: 600 }}>
              {advice.needsRetake ? 'По этому фото не стоит менять настройку' : advice.reliable ? VERDICT_TEXT[advice.verdict] : 'Размер частиц по фото'}
            </div>
            {!advice.needsRetake && advice.reliable && advice.suggested !== undefined && (
              <div style={{ marginTop: 6, fontSize: 16 }}>
                Пробная настройка по твоим замерам: ≈ <b>{advice.suggested} {grinderScale?.unit ?? ''}</b>
                {setting !== null && <span className="small"> (сейчас {setting})</span>}
              </div>
            )}
            <div className="small" style={{ margin: '8px 0 0' }}>
              Оценка помола ≈ <b>{Math.round(stats.d50)} мкм</b> (цель для «{SIZE_LABEL[size]}»: {advice.target[0]}–{advice.target[1]} мкм).
              {advice.expectedD50 !== undefined && (
                <> Ожидание для настройки {setting}: ≈ {Math.round(advice.expectedD50)} мкм.</>
              )}
              {' '}Отдельных крупинок учтено: {stats.n}
              {seg && seg.clumps.length > 0 ? ` (слипшихся комков отброшено: ${seg.clumps.length})` : ''}.
            </div>
          </div>
          {!resultProfileCurrent && <p className="small" role="status">Профиль кофемолки изменился. Открой помощь с помолом заново.</p>}
          {advice.needsRetake && <p className="small">Рассыпь щепотку без комков на белой бумаге и сними сверху, с монетой в той же плоскости.</p>}
          <details className="grind-details">
            <summary>Что повлияло на оценку</summary>
            {advice.notes.map((n, i) => <div key={i} className="small">• {n}</div>)}
          </details>
          <button className="btn" style={{ marginTop: 8 }} disabled={setting === null || saved} onClick={save}>
            {saved ? 'Замер сохранён' : 'Сохранить замер'}
          </button>
          {err && <div className="small" role="alert" style={{ color: '#ff6961' }}>{err}</div>}
          <button className="btn secondary" style={{ marginTop: 8 }} onClick={retake}>Переснять</button>
          <details className="grind-details">
            <summary>Второе мнение ИИ · необязательно</summary>
            {!opinion && (
              <>
                <div className="small">
                  ИИ посмотрит снимок на мелкую пыль, комки и неравномерность.
                </div>
                <button className="btn secondary" disabled={asking} onClick={askAI}>{asking ? 'Смотрю…' : 'Спросить ИИ'}</button>
              </>
            )}
            {aiErr && <div className="small" style={{ color: '#ff6961' }}>{aiErr}</div>}
            {opinion && (
              <div>
                {opinion.comment && <div>{opinion.comment}</div>}
                {opinion.issues.length > 0 && (
                  <div className="small">Заметил: {opinion.issues.map(i => ISSUE_TEXT[i]).join(', ')}.</div>
                )}
                {opinion.verdict === 'unsure' && <div className="small">По этому снимку ИИ судить не берётся.</div>}
                {opinionAgrees(opinion, advice.verdict) === false && (
                  <div className="small">ИИ и замер расходятся.</div>
                )}
              </div>
            )}
          </details>
          <details className="grind-details">
            <summary>Что отмечено на снимке</summary>
            <p className="small">
              🟢 Зелёные кружки — отдельные крупинки кофе. 🟠 Жёлтый пунктир — слипшиеся комки/горка (исключены из расчёта).
            </p>
          </details>
          {resultCalibrated && (
            <div className="card" role="status" style={{ display: 'block', cursor: 'default' }}>
              🔬 Применена условная оптическая поправка по твоим ситам (коэфф. ×{calibrationFactor?.toFixed(2)})
            </div>
          )}
          <div className="small">Масштаб: {pxPerMm.toFixed(1)} пикс/мм.</div>
            </>
          )}
        </>
      )}
    </div>
  )
}
