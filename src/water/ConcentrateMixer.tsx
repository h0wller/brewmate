import { useEffect, useId, useState } from 'react'
import { mixWater, stockFromSalt, type ConcentrateSalt, type StockDose, type WaterAxes } from './concentrates'
import { parseAmount, type MixRecipe } from './profiles'
import { bottleUnit, bottleConcentration, describeBottle, loadBottles, type ConcentrateBottle } from './bottles'

const bottles = [
  { id: 'ca', title: 'Кальций', axis: 'gh' },
  { id: 'mg', title: 'Магний', axis: 'gh' },
  { id: 'buffer', title: 'Буфер', axis: 'alkalinity' },
] as const

// Known hydrate metadata may not be contradicted by the slot. A manually
// recorded GH-only stock remains an explicit unverified choice, not a
// measured calcium/magnesium identification.
function fitsBottle(slot: typeof bottles[number], saved: ConcentrateBottle) {
  return saved.axis === slot.axis && (slot.axis !== 'gh' || !('salt' in saved) ||
    saved.salt === (slot.id === 'ca' ? 'CaCl2-2H2O' : 'MgSO4-7H2O'))
}

const saltOptions = [
  { id: 'CaCl2-2H2O', bottle: 'ca', label: 'Хлорид кальция, дигидрат (CaCl₂·2H₂O)' },
  { id: 'MgSO4-7H2O', bottle: 'mg', label: 'Сульфат магния, гептагидрат (MgSO₄·7H₂O)' },
  { id: 'NaHCO3', bottle: 'buffer', label: 'Гидрокарбонат натрия (NaHCO₃)' },
  { id: 'KHCO3', bottle: 'buffer', label: 'Гидрокарбонат калия (KHCO₃)' },
] as const satisfies readonly { id: ConcentrateSalt; bottle: typeof bottles[number]['id']; label: string }[]

const fieldNumber = new Intl.NumberFormat('en', { maximumSignificantDigits: 10, useGrouping: false })
const number = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 })
const doseNumber = new Intl.NumberFormat('ru', { maximumSignificantDigits: 3 })
const format = (n: number | undefined) => n === undefined ? 'неизвестно' : number.format(n) + ' мг/л CaCO₃'

function readAmount(data: FormData, name: string, label: string) {
  try { return parseAmount(String(data.get(name) ?? '')) }
  catch { throw new Error(`${label}: введи число от нуля или оставь поле пустым.`) }
}

function StockCalculator({ apply }: { apply: (bottle: typeof bottles[number]['id'], value: string) => void }) {
  const title = useId()
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const calculate = (form: HTMLFormElement) => {
    const data = new FormData(form)
    setMessage('')
    setError('')
    try {
      const salt = saltOptions.find(option => option.id === data.get('salt'))
      if (!salt) throw new Error('Выбери точную форму соли с этикетки.')
      const mass = readAmount(data, 'mass', 'Масса соли')
      if (!mass) throw new Error('Масса соли должна быть больше нуля.')
      const volume = readAmount(data, 'stock-volume', 'Объём концентрата')
      if (!volume) throw new Error('Объём концентрата должен быть больше нуля.')
      const result = stockFromSalt(salt.id, mass, volume)
      const bottle = bottles.find(b => b.id === salt.bottle)!
      const concentration = result[bottle.axis]
      apply(bottle.id, fieldNumber.format(concentration))
      setMessage(`${bottle.title}: расчётная концентрация ${bottle.axis === 'gh' ? 'GH' : 'по щёлочности'} ${format(concentration)}. Подставлено в смесь.`)
    } catch (e) {
      setError(e instanceof Error && !(e instanceof RangeError) ? e.message : 'Не удалось рассчитать концентрацию. Проверь массу и объём.')
    }
  }

  return <details>
    <summary id={title}>Не знаю концентрацию: рассчитать по соли</summary>
    <p>Одна пищевая соль на бутылку. Раствори её в питьевой основе с пренебрежимо малой минерализацией, затем долей до указанного конечного объёма. Подпиши соль, массу, объём и дату. Не смешивай концентраты между собой и не пей их неразбавленными.</p>
    <p>Выбери форму, указанную на этикетке. Расчёт номинальный: не учитывает примеси или минералы основы и не проверяет растворимость. Если форма не указана или виден осадок, не используй этот расчёт.</p>
    <form className="water-mixer" aria-labelledby={title} onChange={() => { setError(''); setMessage('') }}
      onSubmit={event => { event.preventDefault(); calculate(event.currentTarget) }}>
      <label>Точная форма соли<select name="salt" defaultValue="" required>
        <option value="" disabled>Выбери по этикетке</option>
        {saltOptions.map(salt => <option key={salt.id} value={salt.id}>{salt.label}</option>)}
      </select></label>
      <label>Масса соли, г<input name="mass" inputMode="decimal" required /></label>
      <label>Объём готового концентрата, мл<input name="stock-volume" inputMode="decimal" required /></label>
      <p>Результат заменит концентрацию только в соответствующем поле смеси. Доза не изменится.</p>
      <button type="submit" className="btn">Рассчитать и подставить</button>
      {error && <p role="alert">{error}</p>}
      <div role="status">{message}</div>
    </form>
  </details>
}

function ConcentrateGuide() {
  return <details>
    <summary>Как приготовить свой концентрат</summary>
    <p>Отдельная чистая закрытая бутылка на каждую соль: точная пищевая форма с этикетки, масса, дата.
      Раствори одну соль в питьевой основе с пренебрежимо малой минерализацией и долей до конечного объёма —
      не «добавь в литр», а именно до 1,000 л готового раствора. Смесь собирай так же: дозы концентратов — в мерную посуду,
      затем вода до конечного объёма. Не добавляй 40 мл концентрата в уже готовый литр воды: конечный объём включает концентраты.
      Не смешивай концентраты между собой и не пей их неразбавленными.
      Если форма соли неизвестна, соль не пищевая или виден осадок — этот расчёт не используй.</p>
    <p>Проверенный пример на конечный 1,000 л (номинальная чистота 100%; нужны весы с точностью до 0,001 г):</p>
    <ul>
      <li>CaCl₂·2H₂O — 1,469 г: сток GH ≈ 1000 мг/л CaCO₃; 1 мл в конечном 1 л даёт ≈ 1 мг/л GH и добавляет Ca и Cl.</li>
      <li>MgSO₄·7H₂O — 2,463 г: сток GH ≈ 1000 мг/л CaCO₃; 1 мл в конечном 1 л даёт ≈ 1 мг/л GH и добавляет Mg и SO₄.</li>
      <li>NaHCO₃ (пищевая сода, не разрыхлитель) — 1,679 г: сток по щёлочности ≈ 1000 мг/л CaCO₃; 1 мл в 1 л даёт ≈ 1 мг/л щёлочности и добавляет Na и HCO₃.</li>
      <li>KHCO₃ — 2,001 г: сток по щёлочности ≈ 1000 мг/л CaCO₃; добавляет K и HCO₃. Не заменяй соду им грамм в грамм.</li>
    </ul>
    <p>Это расчёт по формулам солей, не измерение готового раствора. Источники молярных масс:{' '}
      <a href="https://pubchem.ncbi.nlm.nih.gov/compound/24844" target="_blank" rel="noreferrer">CaCl₂·2H₂O</a>,{' '}
      <a href="https://pubchem.ncbi.nlm.nih.gov/compound/24843" target="_blank" rel="noreferrer">MgSO₄·7H₂O</a>,{' '}
      <a href="https://pubchem.ncbi.nlm.nih.gov/compound/516892" target="_blank" rel="noreferrer">NaHCO₃</a>,{' '}
      <a href="https://pubchem.ncbi.nlm.nih.gov/compound/516893" target="_blank" rel="noreferrer">KHCO₃</a>.
      Запиши бутылку в «Мои концентраты» выше — и она появится здесь.</p>
  </details>
}

function ReadyConcentrates() {
  return <details>
    <summary>Готовые концентраты: Lotus и APAX</summary>
    <p>BrewMate не рассчитывает GH и щёлочность готовых концентратов и не подставляет их в калькулятор ниже:
      производители не публикуют концентрацию в мг/л CaCO₃ на мл и объём капли в мл. Дозируй строго по инструкции на этикетке.</p>
    <p><strong>Lotus.</strong> Официальный производитель — <a href="https://lotuscoffeeproducts.com/products/lotus-water-1" target="_blank" rel="noreferrer">Lotus Coffee Products</a>:
      четыре отдельные бутылки (MgCl₂, CaCl₂, NaHCO₃, KHCO₃). Дозирование — каплями по их
      {' '}<a href="https://lotuscoffeeproducts.com/pages/product-instructions" target="_blank" rel="noreferrer">калькулятору рецептов</a>.
      Пример на 1,000 л деминерализованной воды, прямой наконечник, рецепт Simple and Sweet
      (оси Mg 30, Ca 60, K 15, Na 25 ppm по производителю): Mg — 7 капель, Ca — 13, K — 7, Na — 11.
      Круглый наконечник даёт другую каплю — считай строго по типу своего наконечника в их калькуляторе.</p>
    <p><strong>APAX.</strong> Официальный сайт — <a href="https://apaxlab.com/pages/water-recipe-calculator" target="_blank" rel="noreferrer">apaxlab.com</a>:
      готовые смеси солей дозируются граммами концентрата на литр деминерализованной воды, рабочий диапазон производителя — 3–4 г/л
      суммарно с целью 90–120 ppm ([<a href="https://apaxlab.com/blogs/news/apax-lab-recipes" target="_blank" rel="noreferrer">инструкция APAX</a>]);
      их калькулятор считает 15 капель на грамм. GH и щёлочность APAX принципиально не публикует, поэтому в калькулятор BrewMate такой концентрат не подставить.</p>
  </details>
}

export function ConcentrateMixer({ onUseMix, bottlesVersion = 0 }: { onUseMix: (water: WaterAxes, recipe: MixRecipe) => void; bottlesVersion?: number }) {
  const title = useId()
  const [concentrations, setConcentrations] = useState<Partial<Record<typeof bottles[number]['id'], string>>>({})
  const [savedBottles, setSavedBottles] = useState<ConcentrateBottle[] | null>(() => {
    try { return loadBottles().filter(b => bottleUnit(b) === 'volume') } catch { return null }
  })
  const [selectedBottles, setSelectedBottles] = useState<Partial<Record<typeof bottles[number]['id'], string>>>({})
  // A bottle recorded while this mixer is already open must become selectable without reopening it.
  // If the selected bottle changed or disappeared, its old concentration and mix result are no longer valid.
  useEffect(() => {
    if (!bottlesVersion) return
    let next: ConcentrateBottle[] | null
    try { next = loadBottles().filter(b => bottleUnit(b) === 'volume') } catch { next = null }
    setSavedBottles(next)
    let invalidated = false
    for (const bottle of bottles) {
      const id = selectedBottles[bottle.id]
      if (!id) continue
      const saved = next?.find(item => item.id === id)
      if (!saved || !fitsBottle(bottle, saved) || fieldNumber.format(bottleConcentration(saved)) !== concentrations[bottle.id]) {
        invalidated = true
        setSelectedBottles(previous => ({ ...previous, [bottle.id]: '' }))
        setConcentrations(previous => ({ ...previous, [bottle.id]: '' }))
      }
    }
    if (invalidated) clearMix()
    // Selection and field values are read at the moment the bottle list changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bottlesVersion])
  const [mix, setMix] = useState<ReturnType<typeof mixWater>>()
  const [mixRecipe, setMixRecipe] = useState<MixRecipe>()
  const [error, setError] = useState('')

  // Any edit invalidates the result and its recipe together.
  const clearMix = () => { setMix(undefined); setMixRecipe(undefined) }

  const applyBottle = (bottleId: typeof bottles[number]['id'], value: string) => {
    setConcentrations(previous => ({ ...previous, [bottleId]: value }))
    const id = selectedBottles[bottleId]
    const saved = id ? savedBottles?.find(item => item.id === id) : undefined
    if (id && (!saved || fieldNumber.format(bottleConcentration(saved)) !== value)) {
      setSelectedBottles(previous => ({ ...previous, [bottleId]: '' }))
    }
    setError('')
    clearMix()
  }

  // An explicit pick from the list sets selection and concentration together;
  // routing it through applyBottle would read the previous selection and clear the new one.
  const selectSavedBottle = (bottleId: typeof bottles[number]['id'], saved: ConcentrateBottle | undefined) => {
    setSelectedBottles(previous => ({ ...previous, [bottleId]: saved?.id ?? '' }))
    setConcentrations(previous => ({
      ...previous,
      [bottleId]: saved ? fieldNumber.format(bottleConcentration(saved)) : '',
    }))
    setError('')
    clearMix()
  }

  const calculate = (form: HTMLFormElement) => {
    const data = new FormData(form)
    const field = (name: string, label: string) => readAmount(data, name, label)
    clearMix()
    setError('')
    try {
      const finalMl = field('volume', 'Итоговый объём')
      if (!finalMl) throw new Error('Введи итоговый объём больше нуля.')
      const doses: StockDose[] = []
      const parts: MixRecipe['parts'] = []
      for (const bottle of bottles) {
        const ml = field(`${bottle.id}-ml`, `${bottle.title}: доза`) ?? 0
        if (!ml) continue
        const concentration = field(`${bottle.id}-stock`, `${bottle.title}: концентрация`)
        if (concentration === undefined) throw new Error(`${bottle.title}: нужна концентрация с этикетки или из расчёта.`)
        doses.push({ ml, stock: { gh: 0, alkalinity: 0, [bottle.axis]: concentration } })
        const selectedId = selectedBottles[bottle.id]
        const saved = selectedId ? savedBottles?.find(item => item.id === selectedId) : undefined
        if (selectedId && (!saved || !fitsBottle(bottle, saved))) throw new Error('Выбери подходящую бутылку заново.')
        const name = saved?.name ?? bottle.title
        parts.push({ name, axis: bottle.axis, concentration, ml })
      }
      if (!doses.length) throw new Error('Введи дозу хотя бы одного концентрата.')
      if (doses.reduce((sum, dose) => sum + dose.ml, 0) > finalMl) {
        throw new Error('Суммарная доза концентратов больше итогового объёма.')
      }
      const base = {
        gh: field('base-gh', 'GH основы'),
        alkalinity: field('base-alkalinity', 'Щёлочность основы'),
      }
      setMix(mixWater(finalMl, base, doses))
      // Frozen with the result: later bottle edits never rewrite this recipe.
      setMixRecipe({
        finalMl,
        base: {
          ...(base.gh !== undefined ? { gh: base.gh } : {}),
          ...(base.alkalinity !== undefined ? { alkalinity: base.alkalinity } : {}),
        },
        parts,
      })
    } catch (e) {
      setError(e instanceof Error && !(e instanceof RangeError) ? e.message : 'Не удалось рассчитать смесь. Проверь объёмы и концентрации.')
    }
  }

  return <details onToggle={event => {
    // Re-read on open so a bottle just recorded above is selectable without a reload.
    if (event.currentTarget.open) {
      try { setSavedBottles(loadBottles().filter(b => bottleUnit(b) === 'volume')) } catch { setSavedBottles(null) }
    }
  }}>
    <summary id={title}>Рассчитать воду из концентратов</summary>
    <p>Для отдельных бутылок: кальций и магний добавляют жёсткость, гидрокарбонатный буфер — щёлочность. Не подходит для готовых смесей солей.</p>
    <p>Если выбираешь сохранённую бутылку, введи только дозу: крепость подставится сама. При ручном вводе указывай концентрацию в пересчёте на CaCO₃, не массу соли и не TDS. Используй питьевую основу и растворы из пищевых солей. Не пей концентраты неразбавленными.</p>
    <ConcentrateGuide />
    <ReadyConcentrates />
    <StockCalculator apply={applyBottle} />
    <form className="water-mixer" aria-labelledby={title} onChange={() => { setError(''); clearMix() }}
      onSubmit={event => { event.preventDefault(); calculate(event.currentTarget) }}>
      <label>Итоговый объём воды, мл<input name="volume" inputMode="decimal" defaultValue="1000" required /></label>
      <fieldset>
        <legend>Основа</legend>
        <p>Заполни только то, что знаешь. Нулевые значения вводи явно.</p>
        <label>GH основы, мг/л CaCO₃<input name="base-gh" inputMode="decimal" /></label>
        <label>Щёлочность основы, мг/л CaCO₃<input name="base-alkalinity" inputMode="decimal" /></label>
      </fieldset>
      {bottles.map(bottle => {
        const choices = savedBottles?.filter(saved => fitsBottle(bottle, saved))
        const selected = choices?.find(saved => saved.id === selectedBottles[bottle.id])
        const doseHelp = `${title}-${bottle.id}-dose-help`
        const axis = bottle.axis === 'gh' ? 'жёсткости' : 'щёлочности'
        return <fieldset key={bottle.id}>
          <legend>{bottle.title}</legend>
          {!!choices?.length && <label>{bottle.title}: сохранённая бутылка
            <select value={selectedBottles[bottle.id] ?? ''} onChange={event => {
              selectSavedBottle(bottle.id, choices.find(item => item.id === event.currentTarget.value))
            }}>
              <option value="">Вручную</option>
              {choices.map(saved => <option key={saved.id} value={saved.id}>{describeBottle(saved)}</option>)}
            </select>
          </label>}
          <label>{bottle.title}: доза концентрата, мл
            <input name={`${bottle.id}-ml`} inputMode="decimal" aria-describedby={selected ? doseHelp : undefined} />
          </label>
          {selected && <p id={doseHelp} className="small">
            1 мл этой бутылки на 1 л готовой воды добавляет к {axis} примерно {doseNumber.format(bottleConcentration(selected) / 1000)} мг/л CaCO₃.
          </p>}
          {selected && bottle.axis === 'gh' && !('salt' in selected) &&
            <p className="small">Ион (Ca/Mg) не подтверждён; указана только GH.</p>}
          <label>{bottle.title}: {bottle.axis === 'gh' ? 'GH' : 'щёлочность'} концентрата, мг/л CaCO₃
            <input name={`${bottle.id}-stock`} inputMode="decimal" value={concentrations[bottle.id] ?? ''}
              onChange={event => applyBottle(bottle.id, event.currentTarget.value)} />
          </label>
        </fieldset>
      })}
      <button type="submit" className="btn">Рассчитать смесь</button>
    </form>
    {error && <p role="alert">{error}</p>}
    <div role="status">{mix && <>
      <p>Основы: {number.format(mix.baseMl)} мл. Долей до заданного итогового объёма.</p>
      <p>Добавят концентраты: GH {format(mix.added.gh)} · щёлочность {format(mix.added.alkalinity)}.</p>
      <p>Расчётный итог: GH {format(mix.final.gh)} · щёлочность {format(mix.final.alkalinity)}.</p>
      <p>Это расчёт, не измерение. TDS и pH не рассчитаны.</p>
    </>}</div>
    {mix && mixRecipe && (mix.final.gh !== undefined || mix.final.alkalinity !== undefined) &&
      <button type="button" className="btn secondary" onClick={() => onUseMix(mix.final, mixRecipe)}>Сохранить как профиль</button>}
  </details>
}
