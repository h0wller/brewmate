import { useId, useLayoutEffect, useRef, useState } from 'react'
import { bottleConcentration, bottleUnit, describeBottle, loadBottles, type ConcentrateBottle } from './bottles'
import { stableJson } from '../sync/merge'
import { parseAmount, type MixRecipe } from './profiles'
import type { MassMixRecipe } from './massMix'
import { baseFractionWithoutHardness, planConcentrateDoses, dosePlanReasonText, type DosePlan } from './planDoses'

type Slot = 'ca' | 'mg' | 'buffer'
const slots: Slot[] = ['ca', 'mg', 'buffer']
const slotTitle: Record<Slot, string> = { ca: 'Кальций', mg: 'Магний', buffer: 'Буфер' }
const missingShare = 'Выбери вклад кальция и магния в добавленную жёсткость.'
const doseKey: Record<Slot, 'ca' | 'mg' | 'buffer'> = { ca: 'ca', mg: 'mg', buffer: 'buffer' }

function slotBottles(bottles: ConcentrateBottle[], slot: Slot) {
  return bottles.filter(b => slot === 'buffer' ? b.axis === 'alkalinity'
    : b.axis === 'gh' && (!('salt' in b) || (slot === 'ca' ? b.salt === 'CaCl2-2H2O' : b.salt === 'MgSO4-7H2O')))
}

export function DosePicker({ onUseMix, onUseMassMix, bottlesVersion = 0 }: {
  bottlesVersion?: number
  onUseMix: (composition: { gh?: number; alkalinity?: number }, mix: MixRecipe | undefined) => void
  onUseMassMix: (composition: { ghMgKg?: number; alkalinityMgKg?: number }, mix: MassMixRecipe | undefined) => void
}) {
  const [bottles, setBottles] = useState<ConcentrateBottle[] | null>(() => { try { return loadBottles() } catch { return null } })
  const [picked, setPicked] = useState<Record<Slot, string>>({ ca: '', mg: '', buffer: '' })
  // Keep the draft's measurement basis if the last selected bottle disappears.
  const [unit, setUnit] = useState<'volume' | 'mass'>('volume')
  const [finalText, setFinalText] = useState('1000')
  const [ghText, setGhText] = useState('60')
  const [alkText, setAlkText] = useState('25')
  const [share, setShare] = useState('')
  const shareHintId = useId()
  const shareInput = useRef<HTMLSelectElement>(null)
  const [baseKind, setBaseKind] = useState<'distillate' | 'custom' | 'unknown'>('distillate')
  const [baseGh, setBaseGh] = useState('')
  const [baseAlk, setBaseAlk] = useState('')
  const [stepText, setStepText] = useState('0.1')
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ plan: Extract<DosePlan, { ok: true }>; unit: 'volume' | 'mass'; final: number; base: { gh?: number; alkalinity?: number }; sel: Record<Slot, ConcentrateBottle | undefined> } | null>(null)

  const sel: Record<Slot, ConcentrateBottle | undefined> = {
    ca: slotBottles(bottles ?? [], 'ca').find(b => b.id === picked.ca),
    mg: slotBottles(bottles ?? [], 'mg').find(b => b.id === picked.mg),
    buffer: slotBottles(bottles ?? [], 'buffer').find(b => b.id === picked.buffer),
  }
  const chosen = slots.map(s => sel[s]).filter((b): b is ConcentrateBottle => !!b)
  const mixed = chosen.some(b => bottleUnit(b) !== unit)
  const amountUnit = unit === 'mass' ? 'г' : 'мл'
  const concUnit = unit === 'mass' ? 'мг/кг' : 'мг/л'

  const stocks = {
    ca: sel.ca ? bottleConcentration(sel.ca) : 0,
    mg: sel.mg ? bottleConcentration(sel.mg) : 0,
    buffer: sel.buffer ? bottleConcentration(sel.buffer) : 0,
  }

  // Refresh choices without remounting the form. Unrelated saves must not
  // change the user's draft or a valid result. A selected bottle is a witness
  // of its own identity and basis, not just its mutable ID.
  function refreshBottles(): boolean {
    let next: ConcentrateBottle[]
    try { next = loadBottles() } catch {
      setBottles(null)
      setResult(null)
      return false
    }
    const nextPicked = { ...picked }
    let cleared = false
    let changed = false
    let hardnessCleared = false
    for (const slot of slots) {
      if (!picked[slot]) continue
      const before = sel[slot]
      const after = slotBottles(next, slot).find(b => b.id === picked[slot])
      if (!before || !after || bottleUnit(before) !== bottleUnit(after)) {
        nextPicked[slot] = ''
        cleared = true
        if (slot !== 'buffer') hardnessCleared = true
      } else if (stableJson(before) !== stableJson(after)) changed = true
    }
    setBottles(next)
    if (cleared) setPicked(nextPicked)
    if (hardnessCleared) setShare('')
    if (cleared || changed) {
      setResult(null)
      setError(cleared
        ? 'Концентрат недоступен или изменил тип. Проверь выбор бутылок и рассчитай дозы заново.'
        : 'Выбранный концентрат изменился. Рассчитай дозы заново.')
      return false
    }
    return true
  }

  useLayoutEffect(() => {
    if (bottlesVersion) refreshBottles()
    // Read the current selection when a successful bottle write increments the version.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bottlesVersion])

  function readComposition() {
    const base = baseKind === 'distillate' ? { gh: 0, alkalinity: 0 }
      : baseKind === 'unknown' ? {}
      : { gh: parseAmount(baseGh), alkalinity: parseAmount(baseAlk) }
    return { base, gh: parseAmount(ghText), alk: parseAmount(alkText) }
  }

  let chooseShare = false
  if (sel.ca && sel.mg && !mixed) {
    try {
      const { base, gh, alk } = readComposition()
      chooseShare = gh !== undefined && gh > 0 && alk !== undefined &&
        base.gh !== undefined && base.alkalinity !== undefined &&
        baseFractionWithoutHardness(base, { gh, alkalinity: alk }, stocks.buffer) === undefined
    } catch { /* Invalid numbers are explained on submit. */ }
  }

  function calculate() {
    setError(''); setResult(null)
    if (!bottles) { setError('Не удалось прочитать концентраты.'); return }
    if (!refreshBottles()) return
    if (mixed) { setError('Нельзя смешивать бутылки по массе и по объёму без измеренной плотности. Выбери бутылки одного типа.'); return }
    try {
      const final = parseAmount(finalText); const step = parseAmount(stepText)
      const { base, gh, alk } = readComposition()
      if (!final || !step || gh === undefined || alk === undefined) { setError('Итог и шаг должны быть больше нуля, цель — числом от нуля.'); return }
      if (chooseShare && !share) {
        setError(missingShare)
        shareInput.current?.focus()
        return
      }
      const hardnessShareCa = chooseShare ? Number(share) : sel.ca ? 1 : 0
      const plan = planConcentrateDoses({ unit, final, base, target: { gh, alkalinity: alk }, hardnessShareCa, stocks, step })
      if (!plan.ok) { setError(dosePlanReasonText(plan.reason, unit)); return }
      setResult({ plan, unit, final, base, sel })
    } catch (e) { setError(e instanceof Error ? e.message : 'Проверь числа.') }
  }

  function save() {
    if (!result || !refreshBottles()) return
    const { plan, unit, final, base, sel } = result
    const parts = (['ca', 'mg', 'buffer'] as Slot[]).filter(s => sel[s] && plan.doses[doseKey[s]] > 0)
    if (unit === 'mass') {
      const massMix: MassMixRecipe | undefined = parts.length ? {
        unit: 'mass', finalG: final, base,
        parts: parts.map(s => ({ name: sel[s]!.name, axis: sel[s]!.axis, concentrationMgKg: bottleConcentration(sel[s]!), g: plan.doses[doseKey[s]] })),
      } : undefined
      onUseMassMix({ ghMgKg: plan.actual.gh, alkalinityMgKg: plan.actual.alkalinity }, massMix)
    } else {
      const mix: MixRecipe | undefined = parts.length ? {
        finalMl: final, base,
        parts: parts.map(s => ({ name: sel[s]!.name, axis: sel[s]!.axis, concentration: bottleConcentration(sel[s]!), ml: plan.doses[doseKey[s]] })),
      } : undefined
      onUseMix({ gh: plan.actual.gh, alkalinity: plan.actual.alkalinity }, mix)
    }
  }

  const num = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 })
  return <details>
    <summary>Подобрать дозы</summary>
    <p>Выбери свои бутылки и цель — BrewMate посчитает, сколько отвесить или отмерить из каждой и сколько долить основы. Это стартовая цель, а не «идеальная вода для зерна». Расчёт, не измерение.</p>
    {!bottles ? <p role="alert">Не удалось прочитать концентраты. Данные не изменены.</p> : <form className="water-mixer" onChange={() => { setError(''); setResult(null) }} onSubmit={event => { event.preventDefault(); calculate() }}>
      {(['ca', 'mg', 'buffer'] as Slot[]).map(slot => <label key={slot}>{slotTitle[slot]}: бутылка
        <select value={picked[slot]} onChange={e => {
          if (slot !== 'buffer') setShare('')
          const nextPicked = { ...picked, [slot]: e.currentTarget.value }
          setPicked(nextPicked)
          const nextUnits = new Set(slots.map(s => slotBottles(bottles, s).find(b => b.id === nextPicked[s]))
            .filter((b): b is ConcentrateBottle => !!b).map(bottleUnit))
          // A user choosing a bottle explicitly may change the basis. A background refresh may not.
          if (nextUnits.size) setUnit(nextUnits.has('mass') ? 'mass' : 'volume')
        }}>
          <option value="">Не использовать</option>
          {slotBottles(bottles, slot).map(b => <option key={b.id} value={b.id}>{describeBottle(b)}</option>)}
        </select>
      </label>)}
      {mixed && <p role="alert">Бутылки по массе и по объёму нельзя смешивать без измеренной плотности.</p>}
      <label>Итоговая {unit === 'mass' ? 'масса, г' : 'объём, мл'}<input inputMode="decimal" value={finalText} onChange={e => setFinalText(e.currentTarget.value)} /></label>
      <label>Цель GH, {concUnit} CaCO₃<input inputMode="decimal" value={ghText} onChange={e => setGhText(e.currentTarget.value)} /></label>
      <label>Цель щёлочность, {concUnit} CaCO₃<input inputMode="decimal" value={alkText} onChange={e => setAlkText(e.currentTarget.value)} /></label>
      <label>Основа
        <select value={baseKind} onChange={e => setBaseKind(e.currentTarget.value as typeof baseKind)}>
          <option value="distillate">Дистиллят (GH 0 / щёлочность 0)</option>
          <option value="custom">Своя основа</option>
          <option value="unknown">Неизвестная основа</option>
        </select>
      </label>
      {baseKind === 'custom' && <>
        <label>GH основы, {concUnit}<input inputMode="decimal" value={baseGh} onChange={e => setBaseGh(e.currentTarget.value)} /></label>
        <label>Щёлочность основы, {concUnit}<input inputMode="decimal" value={baseAlk} onChange={e => setBaseAlk(e.currentTarget.value)} /></label>
      </>}
      {chooseShare && <div>
        <label>Кальций и магний: вклад в добавленную жёсткость
          <select ref={shareInput} name="hardness-share" value={share} aria-describedby={shareHintId}
            aria-invalid={error === missingShare} onChange={e => setShare(e.currentTarget.value)}>
            <option value="">Выбери пропорцию</option>
            <option value="0.5">Поровну</option>
            <option value="0.3333333333333333">Больше магния (⅔)</option>
            <option value="0.6666666666666666">Больше кальция (⅔)</option>
            <option value="0">Только магний</option>
            <option value="1">Только кальций</option>
          </select>
        </label>
        <p id={shareHintId}>Это вклад бутылок в жёсткость, не доля по массе и не совет для зерна.</p>
      </div>}
      <label>Шаг инструмента, {amountUnit}<input inputMode="decimal" value={stepText} onChange={e => setStepText(e.currentTarget.value)} /></label>
      <button type="submit" className="btn">Рассчитать дозы</button>
      {error && <p role="alert">{error}</p>}
      {result && <div>
        <div role="status">
        {result.sel.ca && !result.sel.mg && result.plan.doses.ca > 0 && <p>Добавленную жёсткость даст кальций.</p>}
        {result.sel.mg && !result.sel.ca && result.plan.doses.mg > 0 && <p>Добавленную жёсткость даст магний.</p>}
        <p>{Object.values(result.plan.doses).some(dose => dose > 0)
          ? 'Отвесь/отмерь: ' + (['ca', 'mg', 'buffer'] as Slot[]).filter(s => result.plan.doses[doseKey[s]] > 0).map(s =>
            `${slotTitle[s]} ${num.format(result.plan.doses[doseKey[s]])} ${amountUnit}`).join(' · ') + '.'
          : 'Концентраты не нужны.'}</p>
        <p>Долить основы: {num.format(result.plan.baseTopUp)} {amountUnit} — до итоговых {num.format(result.final)} {amountUnit}, не к уже готовому итогу.</p>
        <p>После округления: GH {num.format(result.plan.actual.gh)} · щёлочность {num.format(result.plan.actual.alkalinity)} {concUnit} CaCO₃.</p>
        <p>Это расчёт, не измерение. TDS и pH не рассчитаны.</p>
        </div>
        <button type="button" className="btn secondary" onClick={save}>Сохранить как профиль</button>
      </div>}
    </form>}
  </details>
}
