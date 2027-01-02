import type { BeanProfile } from '../../types'
import { recommend } from '../../beans/engine'
import type { MethodKey, MoccamasterMode, WaterKey } from '../../beans/engine'
import { METHODS, WATER_PROFILES } from '../../beans/engine'
import type { SkillLevel } from '../level'
import { describeWater, waterSnapshot, type WaterSnapshot } from '../../water/profiles'
import { PRESET_DISCLAIMER, PRESET_ADJUSTMENT_LIMIT, PRESET_EVIDENCE } from '../../beans/presetEvidence'

/* Детерминированный сценарий: рецепт по зерну (без LLM). */
export function recipeAdvice(
  bean: BeanProfile,
  method: MethodKey = 'v60',
  dose = 15,
  waterProfile: WaterKey | null = null,
  level: SkillLevel = 'enthusiast',
  moccamasterMode?: MoccamasterMode,
  plannedWater?: WaterSnapshot,
): string {
  if (!Number.isFinite(dose) || dose < 1 || dose > 500) return 'Доза для рекомендации должна быть от 1 до 500 г.'
  const effectiveWaterProfile = waterProfile ?? 'balanced'
  const rec = recommend(bean, method, effectiveWaterProfile, dose, moccamasterMode)
  const water = Math.round(dose * rec.ratio)
  const lines = [
    `Метод: ${METHODS[method].label}.`,
    PRESET_DISCLAIMER,
    PRESET_EVIDENCE[method].boundary,
    PRESET_ADJUSTMENT_LIMIT,
    `Доза ${dose} г, вода ${water} г (пропорция 1:${rec.ratio}).`,
    waterSnapshot(plannedWater)
      ? 'Плановая вода: ' + describeWater(plannedWater) + '. Состав сохранён как контекст, численные поправки по нему не рассчитываются.'
      : waterProfile
      ? `Профиль воды: ${WATER_PROFILES[effectiveWaterProfile].label.replace(/^\S+\s/, '')}.`
      : `Базовое допущение (вода не выбрана): ${WATER_PROFILES[effectiveWaterProfile].label.replace(/^\S+\s/, '')}.`,
    method === 'moccamaster' ? 'Нагрев при штатном заливе — автоматический.' : `Температура ${rec.temp} °C.`,
    `Помол: ${rec.size}${rec.nudge === -1 ? ' (чуть мельче)' : rec.nudge === 1 ? ' (чуть крупнее)' : ''}.`,
    method === 'moccamaster'
      ? rec.moccamasterMode === 'standard'
        ? 'Штатный цикл без ручного предсмачивания.'
        : `Ручное предсмачивание в этом плане: ${rec.bloom} с.`
      : method === 'v60' || method === 'drip'
        ? `Блюм: ${rec.bloom} с.`
        : 'Отдельное предсмачивание не предусмотрено этим рецептом.',
  ]
  if (level === 'beginner') {
    lines.push('Начни с этих параметров и меняй за раз только один показатель.')
  } else if (level === 'pro') {
    lines.push(`Ориентир общей шкалы крупности: ${rec.coarseness.toFixed(1)} из 6 — это не клики конкретной кофемолки.`)
    lines.push('Меняй один параметр за итерацию и фиксируй время/вкус, чтобы оценивать причинную связь.')
  } else {
    lines.push('Используй это как стартовую точку и корректируй по вкусу и времени пролива.')
  }
  if (rec.tips.length) lines.push('Советы: ' + rec.tips.join(' '))
  return lines.join('\n')
}
