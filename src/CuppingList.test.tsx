import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { CuppingLot, CuppingSession } from './types'
import { CuppingList } from './CuppingList'

function renderList(form: CuppingSession['form']): string {
  const lot: CuppingLot = {
    id: 'lot-1',
    name: 'Лот A',
    assessmentVersion: 2,
    quality: {
      aroma: 8,
      clean: 8,
      sweet: 8,
      acidity: 8,
      mouthfeel: 8,
      flavor: 8,
      aftertaste: 8,
      balance: 8,
      overall: 8,
      body: 8,
    },
    cups: {
      sweetness: Array(5).fill(true),
      uniformity: Array(5).fill(true),
      clean: Array(5).fill(true),
    },
    defects: [],
    defectsReviewed: true,
  }
  const session: CuppingSession = {
    id: 'session-1',
    title: 'Пробный каппинг',
    form,
    createdAt: 0,
    lots: [lot],
  }

  return renderToStaticMarkup(
    <CuppingList
      sessions={[session]}
      onOpen={() => undefined}
      onCreate={() => undefined}
      onDelete={() => undefined}
    />,
  )
}

describe('CuppingList score provenance disclosure', () => {
  it('labels completed CoE scores as a local, non-official BrewMate model', () => {
    const html = renderList('coe')

    expect(html).toContain('лучший балл 82')
    expect(html.toLowerCase()).toContain('локальная модель brewmate')
    expect(html).toContain('не является официальной оценкой Cup of Excellence')
  })

  it('does not add the CoE disclosure to SCA list entries', () => {
    const html = renderList('sca')

    expect(html).toContain('лучший балл 86')
    expect(html.toLowerCase()).not.toContain('локальная модель brewmate')
    expect(html).not.toContain('не является официальной оценкой Cup of Excellence')
  })
})
