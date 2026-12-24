import type { LobbyView } from './roomViewTypes'

const number = (value:number|null) =>
  value === null ? 'нет данных' : value.toLocaleString('ru-RU',{maximumFractionDigits:2})
const line = (value:string) => value.replace(/[\r\n\t\u0085\u2028\u2029]/gu,' ').trim()

export function roomResultsCoverage(view:LobbyView) {
  const lots = view.method === 'sca-103-2024' ? view.descriptiveResults : view.results
  if (view.revealed !== true || !lots?.length) return null
  const included = lots[0].count
  if (!Number.isSafeInteger(included) || included < 0 || included > view.joined ||
      lots.some(lot => lot.count !== included)) return null
  return {included,joined:view.joined}
}

// Use the joined roster, not the room's configured maximum.
export function roomLotCardCount(joined:number,count:number):string {
  if (!Number.isSafeInteger(count) || count < 0) return 'нет данных'
  if (!Number.isSafeInteger(joined) || joined < count) return String(count)
  return `${count} из ${joined}`
}

// Export only shared aggregates already shown after reveal; never include room credentials or individual cards.
export function roomResultsText(view:LobbyView):string|null {
  if (view.revealed !== true) return null
  const coverage = roomResultsCoverage(view)
  const participation = coverage ? [`В итогах ${coverage.included} из ${coverage.joined} карточек.`,
    ...(coverage.included < coverage.joined ? ['Неотправленные карточки не учитываются.'] : []),
  ] : []
  if (view.method === 'sca-103-2024' && view.descriptiveResults?.length) {
    return ['BrewMate · Итоги каппинга · CVA-103', 'Описание чашки. Интенсивность: 0–15, не балл качества.', ...participation,'',
      ...view.descriptiveResults.flatMap((lot,i) => [
        `Лот ${i+1}: ${line(lot.name)} · карточек: ${roomLotCardCount(view.joined,lot.count)}`,
        ...lot.intensity.map(item => `${line(item.section)}: среднее ${number(item.mean)} · ответов: ${item.count}` +
          (item.count >= 2 && item.range ? ` · от ${number(item.range.min)} до ${number(item.range.max)}` : '')),
        ...lot.tags.flatMap(group => [
          `${line(group.title)} · отметили группу: ${group.denominator}`,
          ...group.frequencies.map(tag => `  ${line(tag.label)}: ${tag.count} из ${group.denominator}`),
          ...(!group.frequencies.length ? [group.denominator ? '  Дескрипторы не выбраны' : '  Нет данных'] : []),
        ]),'',
      ]),
    ].join('\n')
  }
  if (view.method !== 'sca-104-2024' || !view.results?.length) return null
  return ['BrewMate · Итоги каппинга · CVA-104', 'Оценка качества.', ...participation,'',
    ...view.results.map((lot,i) => `Лот ${i+1}: ${line(lot.name)} · карточек: ${roomLotCardCount(view.joined,lot.count)} · среднее: ${number(lot.mean)}` +
      (lot.count >= 2 && lot.spread !== null ? ` · разброс: ${number(lot.spread)}` : '')),
    '',
  ].join('\n')
}
