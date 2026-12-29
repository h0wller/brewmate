import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrewLog } from '../types'
import { EXTRACTION_RECORDS_KEY } from './storedHistoryReader'
import { SavedExtractionComparison } from './SavedExtractionComparison'

const cup = (id: string, createdAt: number): BrewLog => ({
  id, title: id, method: 'v60', doseG: 15, waterG: 250, tempC: 93,
  steps: [], startedAt: createdAt + 1, createdAt, durationS: 120,
})

function stubStorage(logs: BrewLog[], records: unknown[]) {
  const values: Record<string, string> = {
    'brewmate.logs.v1': JSON.stringify(logs),
    [EXTRACTION_RECORDS_KEY]: JSON.stringify(records),
  }
  vi.stubGlobal('localStorage', { getItem: (key: string) => values[key] ?? null })
}

afterEach(() => vi.unstubAllGlobals())

describe('SavedExtractionComparison', () => {
  it('does not label an unsupported measurement as a selected reading', () => {
    const first = cup('first', 10)
    const second = cup('second', 20)
    stubStorage([first, second], [
      { version: 1, id: 'a-unsupported', logId: first.id,
        cupAnchor: { createdAt: first.createdAt, startedAt: first.startedAt },
        measurement: { version: 2 } },
      { version: 1, id: 'b-manual', logId: second.id,
        cupAnchor: { createdAt: second.createdAt, startedAt: second.startedAt },
        measurement: { version: 1, selectedReadingIndex: 0, readings: [{
          source: 'manual', instrument: 'other-refractometer', tdsPercent: 1.4, recordedAtMs: 99,
        }] } },
    ])

    const html = renderToStaticMarkup(<SavedExtractionComparison first={first} second={second} picked={['', '']} onPick={() => undefined} />)

    expect(html).toContain('Есть замеры без подтверждённой привязки или в неподдерживаемом формате; они не используются.')
    expect(html).toMatch(/<th scope="row">Выбранный замер<\/th><td>—<\/td><td>Замер 1<\/td>/)
    // The source cells retain exact measurement text; the empty, aria-hidden spans label the stacked visual layout.
    const sourceRow = html.match(/<th scope="row">Источник замера<\/th>(.*?)<\/tr>/)?.[1] ?? ''
    const cells = [...sourceRow.matchAll(/<td>(.*?)<\/td>/g)].map(match => match[1])
    expect(cells).toHaveLength(2)
    expect(cells[0]).toMatch(/^<span (?=[^>]*aria-hidden="true")(?=[^>]*data-cup="Первая чашка")[^>]*><\/span>—$/)
    expect(cells[1]).toMatch(/^<span (?=[^>]*aria-hidden="true")(?=[^>]*data-cup="Вторая чашка")[^>]*><\/span>Другой рефрактометр, вручную$/)
  })
  it('does not render a positive but sub-display-resolution beverage TDS as zero', () => {
    const first=cup('first',10),second=cup('second',20)
    const make=(log:BrewLog,tdsPercent:number)=>({
      version:1,id:'measure-'+log.id,logId:log.id,
      cupAnchor:{createdAt:log.createdAt,startedAt:log.startedAt},
      measurement:{version:1,selectedReadingIndex:0,readings:[{source:'manual',instrument:'other-refractometer',tdsPercent,recordedAtMs:99}]},
    })
    stubStorage([first,second],[make(first,0.001),make(second,0.002)])
    const html=renderToStaticMarkup(<SavedExtractionComparison first={first} second={second} picked={['','']} onPick={()=>undefined} />)
    expect(html).toMatch(/TDS напитка<\/th><td>&lt;0,01%<\/td><td>&lt;0,01%<\/td>/)
    expect(html).toContain('+&lt;0,01 п. п.')
  })

})
