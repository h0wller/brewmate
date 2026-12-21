import { waterSnapshot, type MixRecipe, type WaterSnapshot } from './profiles'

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

export function MixInstruction({ water, label }: { water?: WaterSnapshot; label: string }) {
  const mix = waterSnapshot(water)?.mix
  if (!mix) return null
  return <details style={{ overflowWrap: 'anywhere' }}>
    <summary style={{ paddingBlock: 12, cursor: 'pointer' }}>{label}</summary>
    <MixSteps mix={mix} />
  </details>
}
