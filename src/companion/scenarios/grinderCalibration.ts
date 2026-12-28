import type { GrinderProfile } from '../../types'
import { matchRecipeGrinder } from '../../grinders/recipeSetting'
import { smartSettingFor } from '../../grinders/profile'
import { SIZE_LABEL } from '../../grinders/size'
import type { GrindSize } from '../../grinders/size'
import type { Recipe } from '../../types'

/* Детерминированный сценарий: калибровка кофемолки. Перевод кликов между
   разными кофемолками сознательно не поддерживается. */
export function grinderCalibrationAdvice(profile: GrinderProfile, recipe?: Recipe): string {
  if (!recipe) return 'Откройте сохранённый рецепт или таймер, чтобы подсказать настройку именно для его помола. Не буду подставлять условное «средний / 3.0».'

  const grind = recipe.grind
  if (!grind?.size) return `В рецепте «${recipe.title}» уровень помола не задан. Выберите его в редакторе рецепта — тогда можно подобрать ориентир для кофемолки.`

  const size: GrindSize = grind.size
  const coarseness = ['extra_fine', 'fine', 'medium_fine', 'medium', 'medium_coarse', 'coarse', 'extra_coarse'].indexOf(size)
  const lines = [
    `Рецепт: ${recipe.title}.`,
    `Уровень помола: ${SIZE_LABEL[size]} (крупность ${coarseness.toFixed(1)} по общей шкале 0–6, не клики).`,
  ]
  const recipeGrinderId = grind.grinder?.id
  const match = matchRecipeGrinder(grind.grinder, profile.grinder)
  const sameGrinder = match === 'same'
  const differentGrinder = match === 'different'
  if (grind.setting && sameGrinder) {
    lines.push(`В рецепте сохранена настройка: ${grind.setting}.`)
  } else if (grind.setting && differentGrinder) {
    const activeGrinder = profile.grinder!
    lines.push(`В рецепте сохранена настройка для ${grind.grinder?.label ?? recipeGrinderId}: ${grind.setting}. Её не переносим на ${activeGrinder.label ?? activeGrinder.id}.`)
    const calibrated = smartSettingFor(profile, size, coarseness)
    if (calibrated) lines.push(`Ориентир по калибровке ${activeGrinder.label ?? activeGrinder.id}: ${calibrated} (проверьте по вкусу и протоку).`)
  } else if (grind.setting && match === 'unconfirmed') {
    lines.push(`В рецепте сохранена настройка ${grind.setting} для другого или неизвестного экземпляра. Профиль кофемолки не подтверждён; не применяю настройку автоматически.`)
    const calibrated = smartSettingFor(profile, size, coarseness)
    if (calibrated) lines.push(`Отдельный ориентир по текущей калибровке: ${calibrated}.`)
  } else if (grind.setting && !recipeGrinderId) {
    lines.push(`В рецепте сохранена настройка ${grind.setting}, но кофемолка в рецепте не указана: неизвестно, для какой модели она подходит. Не применяю её как настройку текущей кофемолки.`)
    if (profile.grinder) {
      const calibrated = smartSettingFor(profile, size, coarseness)
      if (calibrated) lines.push(`Отдельный ориентир по калибровке ${profile.grinder.label ?? profile.grinder.id}: ${calibrated} (не связан с сохранённой настройкой рецепта).`)
      else lines.push(`Для ${profile.grinder.label ?? profile.grinder.id} нет калибровки на выбранный уровень помола.`)
    } else lines.push('Укажите кофемолку в настройках, чтобы получить её собственный калиброванный ориентир.')
  } else if (profile.grinder) {
    const setting = smartSettingFor(profile, size, coarseness)
    if (setting) lines.push(`Ориентир для ${profile.grinder.label ?? profile.grinder.id}: ${setting}.`)
    else lines.push('Для этой кофемолки нет калибровки на выбранный уровень помола.')
  } else {
    if (grind.setting) lines.push(`В рецепте сохранена настройка ${grind.setting} для ${grind.grinder?.label ?? grind.grinder?.id ?? 'неуказанной кофемолки'}.`)
    lines.push('Кофемолка не выбрана — укажите её в настройках, чтобы получить калиброванный ориентир.')
  }
  lines.push('Не переносите количество кликов между разными кофемолками. Итоговый помол проверяйте по вкусу и времени пролива.')
  return lines.join('\n')
}
