import { waterSnapshot, type MixRecipe, type WaterSnapshot } from './profiles'
import type { MassMixRecipe } from './massMix'

export function MixSteps({ mix }: { mix: MixRecipe }) {
  return <>
    <p>Конечный объём: <strong>{mix.finalMl} мл</strong>. Основа: GH {mix.base.gh ?? 'неизвестно'} мг/л CaCO₃ · щёлочность {mix.base.alkalinity ?? 'неизвестно'} мг/л CaCO₃.</p>
    <ul style={{ paddingInlineStart: 20 }}>
      {mix.parts.map((part, index) => <li key={index}>
        {part.name}: {part.axis === 'gh' ? 'GH' : 'щёлочность'} {part.concentration} мг/л CaCO₃ · отмерить <strong>{part.ml} мл</strong>
      </li>)}
    </ul>
    <p>Отмерь концентраты в мерную посуду, затем долей воду до конечного объёма. Состав указан по расчёту.</p>
  </>
}

export function MassMixSteps({ mix }: { mix: MassMixRecipe }) {
  const number = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 })
  return <>
    <p>Конечная масса: <strong>{mix.finalG} г</strong>. Основа: GH {mix.base.gh ?? 'неизвестно'} мг/кг CaCO₃ · щёлочность {mix.base.alkalinity ?? 'неизвестно'} мг/кг CaCO₃.</p>
    <ul style={{ paddingInlineStart: 20 }}>
      {mix.parts.map((part, index) => <li key={index}>
        {part.name}: {part.axis === 'gh' ? 'GH' : 'щёлочность'} {number.format(part.concentrationMgKg)} мг/кг CaCO₃ · отвесить <strong>{number.format(part.g)} г</strong>
      </li>)}
    </ul>
    <p>Отвесь концентраты по массе, затем долей воду до конечной массы. Граммы не приравнены к миллилитрам. Состав указан по расчёту.</p>
  </>
}

export function MixInstruction({ water, label }: { water?: WaterSnapshot; label: string }) {
  const snapshot = waterSnapshot(water)
  const mix = snapshot?.mix
  const mass = snapshot?.massMix
  if (!mix && !mass) return null
  return <details style={{ overflowWrap: 'anywhere' }}>
    <summary style={{ paddingBlock: 12, cursor: 'pointer' }}>{label}</summary>
    {mass ? <MassMixSteps mix={mass} /> : <MixSteps mix={mix!} />}
  </details>
}
