import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { BrewLog } from './types'
import { JournalList } from './JournalList'

const log = (over: Partial<BrewLog> = {}): BrewLog => ({
  id: '1',
  title: 'Тест',
  method: 'v60',
  doseG: 15,
  waterG: 240,
  tempC: 93,
  steps: [],
  startedAt: 0,
  durationS: 0,
  createdAt: 0,
  ...over,
})

function renderLogs(logs: BrewLog[]): string {
  return renderToStaticMarkup(<JournalList logs={logs} onOpen={() => undefined} />)
}

describe('JournalList weight display', () => {
  it('без finalG не выдаёт плановый вес за факт: явно «план 240 г»', () => {
    const html = renderLogs([log({ doseG: 15, waterG: 240 })])

    expect(html).toContain('план 240 г')
    expect(html).not.toContain('→ 240 г')
  })

  it('с finalG показывает сохранённое значение finalG, округлённое до грамма', () => {
    const html = renderLogs([log({ doseG: 15, waterG: 240, finalG: 238.6 })])

    expect(html).toContain('239 г')
    expect(html).not.toContain('план 240 г')
  })

  it('показывает метод заваривания в карточке несерийной чашки', () => {
    const html = renderLogs([log({ id: 'switch', title: 'Утренняя чашка', method: 'hario-switch' })])

    expect(html).toContain('Hario Switch')
  })

  it('не дублирует V60 в карточке серии', () => {
    const root = log({ id: 'root', title: 'Основа', createdAt: 1 })
    const child = log({
      id: 'child', title: 'Проба', startedAt: 60_000, createdAt: 2,
      trial: { sourceLogId: 'root', variable: 'dose', baselineTaste: 'balanced' },
    })
    const html = renderLogs([root, child])

    expect(html.match(/V60/g)).toHaveLength(2)
  })
})

it('не выдаёт пустую массу старой записи за измеренный ноль и не подставляет нулевой план V60', () => {
  const unknown = renderLogs([JSON.parse(JSON.stringify(log({ doseG: 0, waterG: 0, finalG: NaN })))])
  expect(unknown).toContain('Доза не указана → Вода не указана')
  expect(unknown).not.toContain('→ 0 г')
  expect(renderLogs([log({ finalG: 0 })])).toContain('15 г → 0 г')
  expect(renderLogs([log({ finalG: undefined, waterG: 250 })])).toContain('15 г → план 250 г')
})
