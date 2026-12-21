import type { TrialField } from './brewlog/cupDecision'
import type { RepeatPlan } from './brewlog/repeatPlan'
import { formatGrind } from './grinders/grind'
import { ratioOf } from './recipeScale'
import { fmt } from './useBrewTimer'

const ratio = (plan: RepeatPlan) =>
  ratioOf(plan.doseG, plan.waterG)?.toLocaleString('ru-RU', { maximumFractionDigits: 2 })

export function SwitchTrialPreview({ plan, field, next }: {
  plan: RepeatPlan
  field: TrialField
  next?: RepeatPlan
}) {
  const opening = plan.steps.findIndex((step, i) => step.valve === 'open' && plan.steps[i - 1]?.valve === 'closed')
  const grind = formatGrind(plan.grind) || 'не указан'
  return <div id="trial-help" className="small" style={{ overflowWrap: 'anywhere' }}>
    {field === 'grind'
      ? <>Помол сейчас — {grind}. Впишите настройку своей кофемолки.</>
      : field === 'waterG'
        ? <>Введите массу воды в целых граммах. Кофе останется {plan.doseG} г.</>
        : <>Масса воды и вливания пересчитаются по исходной пропорции с округлением до грамма.</>}
    {next && <div role="status">
      <strong>{field === 'grind' ? <>Новая настройка · {next.grind?.setting}</> : <>
        {field === 'doseG' && <>Кофе {plan.doseG} → {next.doseG} г · </>}
        Вода {plan.waterG}{next.waterG !== plan.waterG && <> → {next.waterG}</>} г
      </>}</strong>
      {field === 'waterG' && <div>Пропорция · 1:{ratio(plan)} → 1:{ratio(next)}</div>}
      <div>Без изменений в плане · {field === 'grind'
        ? <>кофе {plan.doseG} г · вода {plan.waterG} г</>
        : <>помол {grind}</>} · {plan.tempC > 0 ? plan.tempC + ' °C' : 'температура не указана'} · {
          opening > 0
            ? <>открытие клапана в {fmt(plan.steps.slice(0, opening).reduce((sum, step) => sum + step.duration, 0))}</>
            : 'шаги клапана без правок'
        }.</div>
      {next.waterG > plan.waterG && <>Проверьте вместимость своего Switch перед стартом.</>}
    </div>}
  </div>
}
