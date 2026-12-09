import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import type { BrewLog, GrinderProfile } from './types'
import { NumField } from './NumField'
import { findGrinder } from './grinders/catalog'
import { getGrinderScale, parseDialValue } from './grinders/presets'
import { APPROX, settingFor as profileSettingFor } from './grinders/profile'
import { settingAfterSizeChange, type SettingSource } from './grind/setting'
import { tasteForGrindLog } from './brewlog/taste'
import { flowSignal } from './grind/flow'
import { GRIND_SIZES, SIZE_LABEL } from './grinders/size'
import type { GrindSize } from './grinders/size'
import { COINS, computeSieveCalibrationFactor, detectCoinCircle, particleAreaLimits, inspectPhotoCandidates, visibleCandidateBands, FLAG_TEXT, segment, summarize } from './grind/analyze'
import type { Circle, GrindStats, Segmentation } from './grind/analyze'
import { adviseGrind, VERDICT_TEXT } from './grind/advise'
import type { Taste } from './grind/advise'
import { fitCurve } from './grind/curve'
import { activeCalibrationFactor, curvePoints, photoProfileFor, savePhotoProfile } from './grind/store'
import type { GrindCheck, PhotoGrindProfile } from './grind/store'
import { uid } from './storage'
import { AIError, loadAIConfig } from './ai/client'
import { askGrindOpinion, ISSUE_TEXT, opinionAgrees } from './ai/grind'
import type { GrindOpinion } from './ai/grind'
import { imageDataToJpeg } from './ai/image'
import { SIEVE_REFERENCES } from './grind/target'
import type { SieveBracket } from './grind/target'

const MAX_SIDE = 1600
type Step = 'setup' | 'mark' | 'result'
type AnalysisMode = 'photo' | 'sieve'

/* Подставляем только то, что пользователь сам ввёл: настройку из записи журнала или свою калибровку.
   Заводские ориентиры («≈», таблица не подтверждена источниками) как «текущую настройку» не подставляем. */
function defaultSettingForSize(profile: GrinderProfile, size: GrindSize, logSetting?: string): number | null {
  const scale = getGrinderScale(profile.grinder?.id)
  if (logSetting) {
    const parsed = parseDialValue(logSetting, scale)
    if (parsed !== null) return parsed
  }
  const manual = profileSettingFor(profile, size)
  if (manual && !manual.trim().startsWith(APPROX)) return parseDialValue(manual, scale)
  return null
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

function BrewExperimentHint({ taste }: { taste?: Taste }) {
  return <div className="card" style={{ display: 'block', cursor: 'default', marginTop: 12 }}>
    <b>Следующая чашка без фото</b>
    <div className="small">{taste === 'sour'
      ? 'Если кислотность неприятная и чашка недоразвита, попробуй немного мельче. Это гипотеза по вкусу, не доказательство размера.'
      : taste === 'bitter'
        ? 'Если чашка чрезмерно горькая или сушит, попробуй немного крупнее. Горечь также может быть связана с обжаркой, температурой и неравномерностью.'
        : taste === 'ok'
          ? 'Если чашка устраивает, оставь текущий помол. Фото не обязательно.'
          : 'Оцени вкус чашки: если нравится, сохрани настройку; неприятная кислота или горечь — повод выбрать один небольшой эксперимент, а не менять всё сразу.'}</div>
    <div className="small">Оставь дозу, воду и остальные параметры прежними, сравни вкус новой чашки. Это не измерение помола и не калибровка.</div>
  </div>
}

export function GrindHelp({ profile, log, checks, onAddCheck, onDeleteCheck, onBack, onOpenGrinder }: {
  profile: GrinderProfile
  log?: BrewLog
  checks: GrindCheck[]
  onAddCheck: (c: GrindCheck) => void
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
  const [setting, setSetting] = useState<number | null>(() =>
    defaultSettingForSize(profile, initialSize, log?.grind?.setting),
  )
  const settingSource = useRef<SettingSource>((() => {
    const scale = getGrinderScale(profile.grinder?.id)
    if (log?.grind?.setting && parseDialValue(log.grind.setting, scale) !== null) return 'log'
    const manual = profileSettingFor(profile, initialSize)
    return manual && !manual.trim().startsWith(APPROX) && parseDialValue(manual, scale) !== null
      ? 'calibration' : 'none'
  })())
  const [taste, setTaste] = useState<Taste | undefined>(() => tasteForGrindLog(log))
  const flow = useMemo(() => (log ? flowSignal(log) : undefined), [log])
  const [coinId, setCoinId] = useState<string>('')
  const [coinConfirmed, setCoinConfirmed] = useState(false)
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
  const pendingMeasure = useRef<number | null>(null)
  const cancelMeasurement = useCallback(() => {
    if (pendingMeasure.current !== null) {
      window.clearTimeout(pendingMeasure.current)
      pendingMeasure.current = null
    }
  }, [])
  useEffect(() => cancelMeasurement, [cancelMeasurement])

  const invalidateScale = () => {
    cancelMeasurement()
    setBusy(false)
    setCoinConfirmed(false)
  }

  const grinderId = profile.grinder?.id
  const grinderScale = getGrinderScale(grinderId)
  const grinderName = profile.grinder
    ? (findGrinder(profile.grinder.id)?.label ?? profile.grinder.label ?? profile.grinder.id) : undefined

  const curve = useMemo(() => fitCurve(curvePoints(checks, grinderId)), [checks, grinderId])
  const activeFactor = activeCalibrationFactor(checks, grinderId)
  const hasSieveCalibration = checks.some(c => c.source === 'sieve' && typeof c.calibrationFactor === 'number' && c.calibrationFactor >= 0.55 && c.calibrationFactor <= 1.45)
  const savedSieveReferences = useMemo(() => checks.filter(c => c.source === 'sieve'
    && c.sieveBracket !== undefined && typeof c.rawD50 === 'number' && c.rawD50 > 0 && c.n > 0
    && typeof c.calibrationFactor === 'number' && c.calibrationFactor >= 0.55 && c.calibrationFactor <= 1.45
    && (!grinderId || (c.grinderId ?? '') === grinderId)), [checks, grinderId])
  const mine = useMemo(() => checks.filter(c => (c.grinderId ?? '') === (grinderId ?? '')), [checks, grinderId])

  const pickSize = (nextSize: GrindSize) => {
    setSize(nextSize)
    setSieveSaved(false)
    setPhotoProfile(photoProfileFor(profile.grinder?.id, nextSize))
    const nextCalibration = defaultSettingForSize(profile, nextSize)
    const next = settingAfterSizeChange(setting, settingSource.current, nextCalibration)
    settingSource.current = next.source
    setSetting(next.setting)
  }

  const [qualityBlock, setQualityBlock] = useState<ReturnType<typeof inspectPhotoCandidates>['block']>(null)
  const [unresolved, setUnresolved] = useState(0)
  const candidateBands = useMemo(() => mode === 'photo' && qualityBlock && seg
    ? visibleCandidateBands(seg, pxPerMm) : [], [mode, qualityBlock, seg, pxPerMm])
  const advice = useMemo(() => stats && !qualityBlock ? adviseGrind({
    stats, size, taste, flow, curve, grinderId, redClix: profile.redClix,
    currentSetting: setting ?? undefined,
    decimals: grinderScale?.decimals ?? (setting !== null && !Number.isInteger(setting) ? 1 : 0),
  }) : null, [stats, qualityBlock, size, taste, flow, curve, grinderId, grinderScale, profile.redClix, setting])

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
    setErr(''); setBusy(true)
    try {
      const cv = canvas.current!
      await loadToCanvas(f, cv)
      setMaxRadius(Math.max(20, Math.round(Math.min(cv.width, cv.height) * 0.42)))
      const img = cv.getContext('2d')!.getImageData(0, 0, cv.width, cv.height)
      original.current = img
      // Автоматически находим монету на фото
      setCoinCircle(detectCoinCircle(img))
      setCoinId(''); setCoinConfirmed(false)
      setStats(null); setRawStats(null); setCalibrationFactor(null); setSeg(null); setQualityBlock(null); setUnresolved(0); setSaved(false); setSieveSaved(false); setOpinion(null); setAiErr('')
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
    invalidateScale()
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
    invalidateScale()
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
    if (!cv || !img || !coinCircle || !coinConfirmed || busy || pendingMeasure.current !== null) return
    const coin = COINS.find(c => c.id === coinId)
    if (!coin) return
    const k = (coinCircle.r * 2) / coin.mm
    if (!(k > 0)) { setErr('Подгони кольцо под монету.'); return }
    setErr(''); setBusy(true)
    pendingMeasure.current = window.setTimeout(() => {
      pendingMeasure.current = null
      const { minArea, maxArea } = particleAreaLimits(k)

      const analysis = inspectPhotoCandidates(segment(img, {
        exclude: [coinCircle],
        minArea,
        maxArea,
      }), k)
      const { seg: s, stats: raw, block: quality } = analysis
      setQualityBlock(quality)
      setUnresolved(analysis.unresolved)
      setBusy(false)
      if (!raw) {
        if ((s.foregroundPileFraction ?? 0) >= 0.4) {
          setErr('Снимок непригоден для рекомендации по помолу: слишком большая связанная тёмная область. Пересними рассыпанные частицы.'); return
        }
        setErr('Не нашёл достаточно различимых частиц. Можно снять ближе или выбрать эксперимент по вкусу без фото.')
        return
      }
      if (quality) {
        // Keep overlay available for inspection, but no recommendation or
        // calibration/profile write for this rejected sample.
        setRawStats(raw); setStats(raw); setSeg(s); setPxPerMm(k)
        setCalibrationFactor(null); setSieveSaved(false); setErr(''); setStep('result')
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
      setRawStats(raw)
      setCalibrationFactor(mode === 'sieve' ? factor : activeFactor)
      setSeg(s); setStats(st); setPxPerMm(k); setSieveSaved(false); setErr(''); setStep('result')
    }, 30)
  }

  const save = () => {
    if (qualityBlock || !stats || !advice || setting === null) return
    const now = Date.now()
    const checkId = uid()
    if (grinderId) {
      const nextProfile = { grinderId, size, setting: advice.suggested ?? setting, measuredSetting: setting, d50: Math.round(stats.d50), updatedAt: now, checkId }
      /* профиль пишем до замера: иначе неудачная запись оставляет замер в журнале,
         а повторное нажатие добавляет дубль с новым id */
      if (!savePhotoProfile(nextProfile)) {
        setErr('Не удалось сохранить профиль помола. Замер не сохранён — попробуйте ещё раз.')
        return
      }
      setPhotoProfile(nextProfile)
    }
    onAddCheck({
      id: checkId, at: now, createdAt: now, updatedAt: now, source: 'photo', grinderId, setting, size, taste, logId: log?.id,
      d10: Math.round(stats.d10), d50: Math.round(stats.d50), d90: Math.round(stats.d90), n: stats.n,
    })
    setSaved(true)
  }

  const saveSieveReference = () => {
    if (qualityBlock || mode !== 'sieve' || !rawStats || !stats || calibrationFactor === null) return
    const reference = SIEVE_REFERENCES[sieveBracket]
    const now = Date.now()
    const checkId = uid()
    onAddCheck({
      id: checkId, at: now, createdAt: now, updatedAt: now, source: 'sieve',
      ...(grinderId ? { grinderId } : {}),
      ...(setting !== null ? { setting } : {}),
      size, sieveBracket, rawD50: Math.round(rawStats.d50), calibrationFactor,
      d10: Math.round(stats.d10), d50: reference.d50Um, d90: Math.round(stats.d90), n: rawStats.n,
    })
    setSieveSaved(true)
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

  const retake = () => { cancelMeasurement(); setBusy(false); setStep('setup'); setStats(null); setRawStats(null); setCalibrationFactor(null); setSeg(null); setQualityBlock(null); setUnresolved(0); setSaved(false); setSieveSaved(false); setCoinCircle(null); setCoinId(''); setCoinConfirmed(false); setErr(''); setOpinion(null); setAiErr('') }

  return (
    <div>
      <button className="back" onClick={onBack}>← Назад</button>
      <h1>Помощь с помолом</h1>
      {log && <div className="small" style={{ marginTop: 0 }}>Для записи «{log.title}»: настройка взята из неё; подтверждённая вкусовая отметка подставляется только при наличии валидного происхождения. Вкус можно указать заново.</div>}

      {step === 'setup' && (
        <>
          <div className="chips" role="group" aria-label="Режим анализа">
            <button type="button" className={'chip' + (mode === 'photo' ? ' on' : '')} aria-pressed={mode === 'photo'} onClick={() => { setMode('photo'); setErr('') }}>📷 Обычная проверка помола</button>
            <button type="button" className={'chip' + (mode === 'sieve' ? ' on' : '')} aria-pressed={mode === 'sieve'} onClick={() => { setMode('sieve'); setErr('') }}>🔬 Калибровка по ситам (600 / 900 / 1400 мкм)</button>
          </div>
          <div className="small">
            {mode === 'sieve'
              ? 'Выбери фракцию, которую реально отделил ситами, затем сфотографируй её на белой бумаге рядом с монетой. Не используй смесь фракций.'
              : 'Фото даёт приблизительную оценку видимых частиц. Для рекомендации и калибровки нужен достаточно различимый образец; для следующей чашки можно выбрать эксперимент по вкусу и без фото.'}
          </div>
          {mode === 'photo' && hasSieveCalibration && (
            <div className="card" role="status" style={{ display: 'block', cursor: 'default' }}>
              🔬 Оптический анализ откалиброван по твоим ситам (коэфф. ×{activeFactor.toFixed(2)})
            </div>
          )}

          <div className="card" onClick={onOpenGrinder}>
            <div className="grow">
              <div>🔧 {grinderName ?? 'Выбрать кофемолку'}</div>
              <div className="small" style={{ margin: '4px 0 0' }}>
                {grinderName ? `Шкала ${grinderName} используется как базовый ориентир` : 'Выбери кофемолку, чтобы привязать оценку к её шкале'}
              </div>
            </div>
            <span style={{ color: '#4b8ef1', fontSize: 14 }}>изменить →</span>
          </div>

          {mode === 'photo' && <div className="small">Для какого помола проверяем?</div>}
          {mode === 'photo' && <div className="chips">
            {GRIND_SIZES.map(s => (
              <button key={s} className={'chip' + (size === s ? ' on' : '')} onClick={() => pickSize(s)}>{SIZE_LABEL[s]}</button>
            ))}
          </div>}
          {mode === 'sieve' && <>
            <div className="small">Какую просеянную фракцию высыпал на бумагу?</div>
            <div className="chips">
              {([
                ['under-600', '< 600 мкм'],
                ['600-900', '600–900 мкм'],
                ['900-1400', '900–1400 мкм'],
                ['over-1400', '> 1400 мкм'],
              ] as const).map(([bracket, label]) => (
                <button key={bracket} type="button" className={'chip' + (sieveBracket === bracket ? ' on' : '')}
                  aria-pressed={sieveBracket === bracket} onClick={() => { setSieveBracket(bracket); setSieveSaved(false) }}>{label}</button>
              ))}
            </div>
            <div className="small">{SIEVE_REFERENCES[sieveBracket].label}. Эталонный D50: {SIEVE_REFERENCES[sieveBracket].d50Um} мкм.</div>
          </>}

          {photoProfile && (
            <div className="card" style={{ display: 'block', cursor: 'default' }}>
              <b>Последний профиль по фото · {SIZE_LABEL[size]}</b>
              <div className="small" style={{ margin: '4px 0 0' }}>
                рекомендация {photoProfile.setting} {grinderScale?.unit ?? 'дел.'} · замер при {photoProfile.measuredSetting} · D50 ≈ {photoProfile.d50} мкм · {new Date(photoProfile.updatedAt).toLocaleDateString('ru-RU')}
              </div>
              <div className="small" style={{ margin: '4px 0 0' }}>Отдельный ориентир для этой кофемолки. Ручная калибровка и заводские настройки не изменены.</div>
            </div>
          )}

          <div className="small">Какая настройка сейчас стоит на кофемолке?</div>
          <div className="row">
            <NumField value={setting} onValue={v => { settingSource.current = 'user'; setSetting(v); setSieveSaved(false) }} decimal label="Настройка кофемолки" placeholder="напр. 5.5" />
            <span className="small" style={{ margin: 0 }}>
              {grinderScale?.unit ?? 'деление / клики'}{setting !== null && log ? ' (из записи журнала)' : ''}
            </span>
          </div>
          {mode === 'photo' && <div className="small">Как на вкус прошлая заварка? (необязательно)</div>}
          {mode === 'photo' && <div className="chips">
            {([['sour', 'Кисло'], ['bitter', 'Горько'], ['ok', 'Нормально']] as const).map(([t, l]) => (
              <button key={t} className={'chip' + (taste === t ? ' on' : '')} onClick={() => setTaste(taste === t ? undefined : t)}>{l}</button>
            ))}
          </div>}

          {mode === 'photo' && <BrewExperimentHint taste={taste} />}
          <div className="card" style={{ marginTop: 16 }}>
            <b>Как снять для максимальной точности</b>
            <ol className="small" style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              <li>Возьми совсем немного кофе (примерно 0,1–0,2 г, если удобно взвесить). Рассыпь с небольшим расстоянием над гладкой матовой бумагой и слегка постучи по листу. Не нужно разделять каждую крупинку вручную.</li>
              <li>Рядом положи монету и сними строго сверху без резкой тени от телефона.</li>
            </ol>
          </div>

          <input ref={fileRef} type="file" accept="image/*" capture={mode === 'sieve' ? 'environment' : undefined} hidden
            onChange={e => { onFile(e.target.files?.[0]); e.target.value = '' }} />
          <button className="btn" style={{ marginTop: 12 }} disabled={busy} onClick={() => fileRef.current?.click()}>
            {mode === 'sieve' ? '📷 Сфоткать просеянную фракцию' : '📷 Сфоткать помол'}
          </button>
          {err && <div className="small" style={{ color: '#ff6961' }}>{err}</div>}
          {mine.length > 0 && (
            <>
              <div className="small">
                Замеров по этой кофемолке: {mine.length}. {curve
                  ? 'Шкала кофемолки уже выучена — совет будет точным.'
                  : 'Нужны замеры на двух разных настройках, чтобы выучить шкалу.'}
              </div>
              <div className="card" style={{ display: 'block', cursor: 'default' }}>
                {[...mine].sort((a, b) => b.at - a.at).slice(0, 6).map(c => (
                  <div key={c.id} className="row" style={{ marginBottom: 4 }}>
                    <div className="grow">
                      <div>настройка {c.setting} · ≈ {c.d50} мкм</div>
                      <div className="meta">{new Date(c.at).toLocaleDateString('ru-RU')} · {SIZE_LABEL[c.size]}</div>
                    </div>
                    <button className="x" aria-label={`Удалить замер: настройка ${c.setting}`}
                      onClick={() => { if (window.confirm('Удалить этот замер?')) onDeleteCheck(c.id) }}>×</button>
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}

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
            Оранжевое кольцо — только предположение, оно может попасть на кофе. Перетащи его на монету и точно подгони размер:
          </div>
          <div className="row" style={{ marginTop: 6 }}>
            <label>Размер кольца</label>
            <input
              type="range"
              min={20}
              max={maxRadius}
              value={Math.round(coinCircle.r)}
              onChange={e => { invalidateScale(); setCoinCircle({ ...coinCircle, r: Number(e.target.value) }) }}
              style={{ flex: 1, padding: 0 }}
            />
          </div>
          <div className="chips">
            {COINS.map(c => (
              <button key={c.id} className={'chip' + (coinId === c.id ? ' on' : '')} aria-pressed={coinId === c.id} onClick={() => { invalidateScale(); setCoinId(c.id) }}>{c.label}</button>
            ))}
          </div>
          <label className="row" style={{ marginTop: 8 }}>
            <input type="checkbox" checked={coinConfirmed} disabled={!coinId || busy} onChange={e => setCoinConfirmed(e.target.checked)} />
            <span>Кольцо совпадает с краями монеты, номинал выбран верно</span>
          </label>
          {err && <div className="small" role="alert" style={{ color: '#ff6961' }}>{err}</div>}
          <button className="btn" style={{ marginTop: 12 }} disabled={busy || !coinId || !coinConfirmed} onClick={measure}>
            {busy ? 'Считаю…' : 'Измерить помол'}
          </button>
          <button className="btn secondary" style={{ marginTop: 8 }} onClick={retake}>Переснять</button>
        </>
      )}

      {step === 'result' && stats && (
        <>
          {qualityBlock ? (
            <>
              <div className="card" role="alert" style={{ display: 'block', cursor: 'default', marginTop: 12 }}>
                <b>Снимок непригоден для рекомендации по помолу</b>
                <div className="small">{qualityBlock === 'dominant_clumps'
                  ? 'Слишком много комков или большая горка: оставшиеся отдельные частицы могут не представлять весь помол.'
                  : FLAG_TEXT[qualityBlock]}</div>
                <div className="small">Различимые кандидаты: {seg?.particles.length ?? 0} · ниже порога разрешения: {unresolved} · исключённые комки: {seg?.clumps.length ?? 0}. Зелёные отметки показывают только различимые кандидаты, не подтверждение, что это кофе.</div>
                <div className="small">Рассыпь небольшую щепотку на гладкой матовой белой бумаге, отдели крупинки и сними ближе. Настройка и калибровка не сохраняются по этому снимку.</div>
              </div>
              {mode === 'photo' && <BrewExperimentHint taste={taste} />}
              {mode === 'photo' && (
                <div className="card" style={{ display: 'block', cursor: 'default', marginTop: 12 }}>
                  <b>Предварительное наблюдение по отдельным частицам</b>
                  <div className="small">Не описывает весь помол и не используется для калибровки. Это число распознанных кандидатов по размеру проекции на фото, не масса и не ситовой анализ.</div>
                  {candidateBands.length ? <>
                    <ul className="small" style={{ paddingInlineStart: 20 }}>
                      {candidateBands.map(b => <li key={b.minUm}>{b.maxUm === null ? 'От ' + b.minUm : b.minUm + '–<' + b.maxUm} мкм: {b.count}</li>)}
                    </ul>
                    <div className="small">Кандидаты меньше предела разрешения не показаны. Масштаб: {pxPerMm.toFixed(1)} пикс/мм.</div>
                  </> : <div className="small">Недостаточно различимых кандидатов для оценки размеров.</div>}
                </div>
              )}
              <button className="btn secondary" style={{ marginTop: 8 }} onClick={retake}>Переснять</button>
            </>
          ) : mode === 'sieve' ? (
            <>
              <div className="card" style={{ marginTop: 12, display: 'block', cursor: 'default' }}>
                <b>Ситовая калибровка по фото</b>
                <div className="small" style={{ margin: '8px 0 0' }}>
                  Сырой замер камеры: ≈ {rawStats ? Math.round(rawStats.d50) : '—'} мкм (посчитано частиц: {rawStats?.n ?? 0}).
                </div>
                <div className="small" style={{ margin: '6px 0 0' }}>
                  Эталон сита ({SIEVE_REFERENCES[sieveBracket].label}): {SIEVE_REFERENCES[sieveBracket].d50Um} мкм
                  (коридор {SIEVE_REFERENCES[sieveBracket].minUm}–{SIEVE_REFERENCES[sieveBracket].maxUm} мкм).
                </div>
                <div className="small" style={{ margin: '6px 0 0' }}>
                  Поправка проекции камеры: ×{calibrationFactor?.toFixed(2) ?? '—'}.
                  Она корректирует систематическое расхождение этого оптического замера с выбранной физической фракцией.
                </div>
                <div className="small" style={{ margin: '6px 0 0' }}>
                  После сохранения коэффициент будет объединяться с другими ситовыми референсами через медиану. Сохранится реальный результат фото, а не только число эталона.
                </div>
              </div>
              <button className="btn" style={{ marginTop: 8 }} disabled={!rawStats || calibrationFactor === null || sieveSaved} onClick={saveSieveReference}>
                {sieveSaved ? 'Ситовой референс сохранён' : '✅ Сохранить как ситовой референс'}
              </button>
              {sieveSaved && <div className="small" role="status">Сохранён фото-замер, исходный D50 и коэффициент коррекции.</div>}
              <div className="card" style={{ display: 'block', cursor: 'default', marginTop: 12 }}>
                <b>Сохранённые ситовые референсы</b>
                {savedSieveReferences.length === 0
                  ? <div className="small">Пока нет сохранённых ситовых фотографий для этой кофемолки.</div>
                  : [...savedSieveReferences].sort((a, b) => b.at - a.at).map(c => (
                    <div key={c.id} className="row" style={{ marginTop: 8 }}>
                      <div className="grow">
                        <div>{c.sieveBracket ? SIEVE_REFERENCES[c.sieveBracket].label : 'Ситовая фракция'} · эталон D50 {c.d50} мкм</div>
                        <div className="meta">
                          Камера: {c.rawD50 ?? '—'} мкм · коэффициент ×{c.calibrationFactor?.toFixed(2) ?? '—'}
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
              {VERDICT_TEXT[advice.verdict]}{advice.offPct > 0 ? ` (на ~${advice.offPct}%)` : ''}
            </div>
            {advice.suggested !== undefined && (
              <div style={{ marginTop: 6, fontSize: 16 }}>
                Поставь ≈ <b>{advice.suggested} {grinderScale?.unit ?? ''}</b>
                {setting !== null && <span className="small"> (сейчас {setting})</span>}
              </div>
            )}
            <div className="small" style={{ margin: '8px 0 0' }}>
              Оценка помола ≈ <b>{Math.round(stats.d50)} мкм</b> (цель для «{SIZE_LABEL[size]}»: {advice.target[0]}–{advice.target[1]} мкм).
              {advice.expectedD50 !== undefined && (
                <> Ожидание для настройки {setting}: ≈ {Math.round(advice.expectedD50)} мкм.</>
              )}
              {' '}Различимых кандидатов учтено: {stats.n} · ниже порога разрешения: {unresolved}
              {seg && seg.clumps.length > 0 ? ` (слипшихся комков отброшено: ${seg.clumps.length})` : ''}.
            </div>
          </div>
          {advice.notes.map((n, i) => <div key={i} className="small">• {n}</div>)}
          <div className="small">
            🟢 Зелёные кружки — предполагаемые отдельные крупинки кофе. 🟠 Жёлтый пунктир — слипшиеся комки/горка (исключены из расчёта).
          </div>
          <div className="card" style={{ display: 'block', cursor: 'default', marginTop: 12 }}>
            <b>Второе мнение ИИ</b> <span className="small" style={{ margin: 0 }}>необязательно</span>
            {!opinion && (
              <>
                <div className="small" style={{ margin: '6px 0' }}>
                  ИИ посмотрит снимок на мелкую пыль, комки и неравномерность.
                </div>
                <button className="btn secondary" disabled={asking} onClick={askAI}>{asking ? 'Смотрю…' : 'Спросить ИИ'}</button>
              </>
            )}
            {aiErr && <div className="small" style={{ color: '#ff6961' }}>{aiErr}</div>}
            {opinion && (
              <div style={{ marginTop: 6 }}>
                {opinion.comment && <div>{opinion.comment}</div>}
                {opinion.issues.length > 0 && (
                  <div className="small" style={{ margin: '6px 0 0' }}>Заметил: {opinion.issues.map(i => ISSUE_TEXT[i]).join(', ')}.</div>
                )}
                {opinion.verdict === 'unsure' && <div className="small" style={{ margin: '6px 0 0' }}>По этому снимку ИИ судить не берётся.</div>}
                {opinionAgrees(opinion, advice.verdict) === false && (
                  <div className="small" style={{ margin: '6px 0 0' }}>ИИ и замер расходятся.</div>
                )}
              </div>
            )}
          </div>
          <button className="btn" style={{ marginTop: 8 }} disabled={setting === null || saved} onClick={save}>
            {saved ? 'Замер сохранён' : 'Сохранить замер'}
          </button>
          {err && <div className="small" role="alert" style={{ color: '#ff6961' }}>{err}</div>}
          <button className="btn secondary" style={{ marginTop: 8 }} onClick={retake}>Переснять</button>
          {hasSieveCalibration && (
            <div className="card" role="status" style={{ display: 'block', cursor: 'default' }}>
              🔬 Оптический анализ откалиброван по твоим ситам (коэфф. ×{activeFactor.toFixed(2)})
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
