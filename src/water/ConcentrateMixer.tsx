import { useId, useState } from 'react'
import { mixWater, stockFromSalt, type ConcentrateSalt, type StockDose, type WaterAxes } from './concentrates'
import { parseAmount } from './profiles'

const bottles = [
  { id: 'ca', title: 'Кальций', axis: 'gh' },
  { id: 'mg', title: 'Магний', axis: 'gh' },
  { id: 'buffer', title: 'Буфер', axis: 'alkalinity' },
] as const

const saltOptions = [
  { id: 'CaCl2-2H2O', bottle: 'ca', label: 'Хлорид кальция, дигидрат (CaCl₂·2H₂O)' },
  { id: 'MgSO4-7H2O', bottle: 'mg', label: 'Сульфат магния, гептагидрат (MgSO₄·7H₂O)' },
  { id: 'NaHCO3', bottle: 'buffer', label: 'Гидрокарбонат натрия (NaHCO₃)' },
  { id: 'KHCO3', bottle: 'buffer', label: 'Гидрокарбонат калия (KHCO₃)' },
] as const satisfies readonly { id: ConcentrateSalt; bottle: typeof bottles[number]['id']; label: string }[]

const fieldNumber = new Intl.NumberFormat('en', { maximumSignificantDigits: 10, useGrouping: false })
const number = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 })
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

export function ConcentrateMixer({ onUseMix }: { onUseMix: (water: WaterAxes) => void }) {
  const title = useId()
  const [concentrations, setConcentrations] = useState<Partial<Record<typeof bottles[number]['id'], string>>>({})
  const [mix, setMix] = useState<ReturnType<typeof mixWater>>()
  const [error, setError] = useState('')

  const calculate = (form: HTMLFormElement) => {
    const data = new FormData(form)
    const field = (name: string, label: string) => readAmount(data, name, label)
    setMix(undefined)
    setError('')
    try {
      const finalMl = field('volume', 'Итоговый объём')
      if (!finalMl) throw new Error('Введи итоговый объём больше нуля.')
      const doses: StockDose[] = []
      for (const bottle of bottles) {
        const ml = field(`${bottle.id}-ml`, `${bottle.title}: доза`) ?? 0
        if (!ml) continue
        const concentration = field(`${bottle.id}-stock`, `${bottle.title}: концентрация`)
        if (concentration === undefined) throw new Error(`${bottle.title}: нужна концентрация с этикетки или из расчёта.`)
        doses.push({ ml, stock: { gh: 0, alkalinity: 0, [bottle.axis]: concentration } })
      }
      if (!doses.length) throw new Error('Введи дозу хотя бы одного концентрата.')
      if (doses.reduce((sum, dose) => sum + dose.ml, 0) > finalMl) {
        throw new Error('Суммарная доза концентратов больше итогового объёма.')
      }
      setMix(mixWater(finalMl, {
        gh: field('base-gh', 'GH основы'),
        alkalinity: field('base-alkalinity', 'Щёлочность основы'),
      }, doses))
    } catch (e) {
      setError(e instanceof Error && !(e instanceof RangeError) ? e.message : 'Не удалось рассчитать смесь. Проверь объёмы и концентрации.')
    }
  }

  return <details>
    <summary id={title}>Рассчитать воду из концентратов</summary>
    <p>Для отдельных бутылок: кальций и магний добавляют жёсткость, гидрокарбонатный буфер — щёлочность. Не подходит для готовых смесей солей.</p>
    <p>Вводи концентрации в пересчёте на CaCO₃, не массу соли и не TDS. Используй питьевую основу и растворы из пищевых солей. Не пей концентраты неразбавленными.</p>
    <StockCalculator apply={(bottle, value) => {
      setConcentrations(previous => ({ ...previous, [bottle]: value }))
      setError('')
      setMix(undefined)
    }} />
    <form className="water-mixer" aria-labelledby={title} onChange={() => { setError(''); setMix(undefined) }}
      onSubmit={event => { event.preventDefault(); calculate(event.currentTarget) }}>
      <label>Итоговый объём воды, мл<input name="volume" inputMode="decimal" defaultValue="1000" required /></label>
      <fieldset>
        <legend>Основа</legend>
        <p>Заполни только то, что знаешь. Нулевые значения вводи явно.</p>
        <label>GH основы, мг/л CaCO₃<input name="base-gh" inputMode="decimal" /></label>
        <label>Щёлочность основы, мг/л CaCO₃<input name="base-alkalinity" inputMode="decimal" /></label>
      </fieldset>
      {bottles.map(bottle => <fieldset key={bottle.id}>
        <legend>{bottle.title}</legend>
        <label>{bottle.title}: {bottle.axis === 'gh' ? 'GH' : 'щёлочность'} концентрата, мг/л CaCO₃
          <input name={`${bottle.id}-stock`} inputMode="decimal" value={concentrations[bottle.id] ?? ''}
            onChange={event => setConcentrations({ ...concentrations, [bottle.id]: event.currentTarget.value })} />
        </label>
        <label>{bottle.title}: доза концентрата, мл<input name={`${bottle.id}-ml`} inputMode="decimal" /></label>
      </fieldset>)}
      <button type="submit" className="btn">Рассчитать смесь</button>
    </form>
    {error && <p role="alert">{error}</p>}
    <div role="status">{mix && <>
      <p>Основы: {number.format(mix.baseMl)} мл. Долей до заданного итогового объёма.</p>
      <p>Добавят концентраты: GH {format(mix.added.gh)} · щёлочность {format(mix.added.alkalinity)}.</p>
      <p>Расчётный итог: GH {format(mix.final.gh)} · щёлочность {format(mix.final.alkalinity)}.</p>
      <p>Это расчёт, не измерение. TDS и pH не рассчитаны.</p>
    </>}</div>
    {mix && (mix.final.gh !== undefined || mix.final.alkalinity !== undefined) &&
      <button type="button" className="btn secondary" onClick={() => onUseMix(mix.final)}>Сохранить как профиль</button>}
  </details>
}
