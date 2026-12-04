import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { BeanProfile, GrinderProfile } from './types'
import { BeanView } from './BeanView'

function renderBean(bean: BeanProfile): string {
  const profile: GrinderProfile = { calibration: {} }

  return renderToStaticMarkup(
    <BeanView
      bean={bean}
      profile={profile}
      history={[]}
      onChange={() => undefined}
      onBack={() => undefined}
      onMakeRecipe={() => undefined}
      onOpenGrinder={() => undefined}
      onOpenGrindHelp={() => undefined}
      onOpenAI={() => undefined}
    />,
  )
}

describe('BeanView photo roast estimate disclosure', () => {
  it('does not present the photo-derived proxy as an Agtron measurement', () => {
    const html = renderBean({
      id: 'bean-1',
      name: 'Эфиопия',
      createdAt: 0,
      agtron: 70,
      roastLevel: 'light',
      photoColor: 'rgb(160, 120, 80)',
    })

    expect(html).toContain('Оценка обжарки по фото')
    expect(html).toContain('не является измерением Agtron')
    expect(html).toContain('освещение')
    expect(html).toContain('фон')
    expect(html).toContain('камера')
    expect(html).not.toContain('Agtron ≈ 70')
    expect(html).not.toContain('определить обжарку')
  })
})
