import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { BeanProfile, GrinderProfile } from './types'
import type { BeanRecipeSelection } from './companion/types'
import { BeanView } from './BeanView'

function renderBean(bean: BeanProfile, selection?: BeanRecipeSelection): string {
  const profile: GrinderProfile = { calibration: {} }

  return renderToStaticMarkup(
    <BeanView
      bean={bean}
      profile={profile}
      history={[]}
      selection={selection}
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

describe('BeanView selection persistence', () => {
  const bean: BeanProfile = { id: 'bean-1', name: 'Эфиопия', createdAt: 0 }

  it('with selection restores own past choice and shows ready recommendation', () => {
    const html = renderBean(bean, { beanId: 'bean-1', method: 'v60', dose: 15, water: 'balanced' })

    expect(html).toContain('Подсказка без фото: V60, 15 г')
    expect(html).toContain('class="chip on">⚖️ Средний TDS')
    expect(html).not.toContain('Выбери метод и дозу')
  })

  it('without selection shows previous empty screen', () => {
    const html = renderBean(bean)

    expect(html).toContain('Выбери метод и дозу')
    expect(html).not.toContain('Подсказка без фото')
  })
})
