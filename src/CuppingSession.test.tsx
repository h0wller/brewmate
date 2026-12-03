import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { CuppingSession } from './types'
import { CuppingSessionView } from './CuppingSession'

function renderForm(form: CuppingSession['form']): string {
  const session: CuppingSession = {
    id: 'session-1',
    title: 'Пробный каппинг',
    form,
    createdAt: 0,
    lots: [{
      id: 'lot-1',
      name: 'Лот A',
      assessmentVersion: 2,
      quality: {},
      cups: {
        sweetness: Array(5).fill(null),
        uniformity: Array(5).fill(null),
        clean: Array(5).fill(null),
      },
      defects: [],
      defectsReviewed: false,
    }],
  }

  return renderToStaticMarkup(
    <CuppingSessionView session={session} onChange={() => undefined} onBack={() => undefined} />,
  )
}

describe('CuppingSessionView form disclosures', () => {
  it('discloses that the CoE score uses a local BrewMate model', () => {
    const html = renderForm('coe')

    expect(html).toContain('Локальная форма BrewMate')
    expect(html).toContain('не является официальной оценкой Cup of Excellence')
  })

  it('does not show the CoE disclaimer on the SCA form', () => {
    const html = renderForm('sca')

    expect(html).not.toContain('Локальная форма BrewMate')
    expect(html).not.toContain('не является официальной оценкой Cup of Excellence')
  })
})
