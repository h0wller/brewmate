import { useId, useState } from 'react'
import { mixWater, type StockDose } from './concentrates'
import { parseAmount } from './profiles'

const bottles = [
  { id: 'ca', title: 'Кальций', axis: 'gh' },
  { id: 'mg', title: 'Магний', axis: 'gh' },
  { id: 'buffer', title: 'Буфер', axis: 'alkalinity' },
] as const

const number = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 })
const format = (n: number | undefined) => n === undefined ? 'неизвестно' : number.format(n) + ' мг/л CaCO₃'

export function ConcentrateMixer() {
  const title = useId()
  const [mix, setMix] = useState<ReturnType<typeof mixWater>>()
  const [error, setError] = useState('')

  const calculate = (form: HTMLFormElement) => {
    const data = new FormData(form)
    const field = (name: string, label: string) => {
      try { return parseAmount(String(data.get(name) ?? '')) }
      catch { throw new Error(`${label}: введи число от нуля или оставь поле пустым.`) }
    }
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
          <input name={`${bottle.id}-stock`} inputMode="decimal" />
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
  </details>
}
