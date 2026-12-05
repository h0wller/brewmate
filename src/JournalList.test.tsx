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
})
