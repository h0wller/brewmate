import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BeanProfile, BrewLog, GrinderProfile, Recipe } from './types'
import type { BeanRecipeSelection } from './companion/types'
import { DIAL_IN_PROFILES_KEY, type DialInProfile } from './beans/dialInProfile'
import { BeanView } from './BeanView'
import { makeRoasterSource } from './beans/roasterPlan'

function renderBean(
  bean: BeanProfile,
  selection?: BeanRecipeSelection,
  history: BrewLog[] = [],
  profile: GrinderProfile = { calibration: {} },
): string {
  return renderToStaticMarkup(
    <BeanView
      bean={bean}
      profile={profile}
      history={history}
      selection={selection}
      onChange={() => undefined}
      onBack={() => undefined}
      onMakeRecipe={() => undefined} onRepeatSameLot={() => undefined}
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

    expect(html).toContain('V60 · 15 г кофе')
    expect(html).toContain('aria-pressed="true">⚖️ Средний TDS')
    expect(html).not.toContain('Выбери метод и дозу')
  })

  it('without selection shows previous empty screen', () => {
    const html = renderBean(bean)

    expect(html).toContain('Выбери метод и дозу')
    expect(html).not.toContain('aria-label="Стартовый план"')
  })
})

describe('BeanView Moccamaster mode', () => {
  const bean: BeanProfile = { id: 'bean-1', name: 'Эфиопия', createdAt: 0 }

  it('exposes both modes and does not claim prewet in the standard cycle', () => {
    const html = renderBean(bean, { beanId: 'bean-1', method: 'moccamaster', dose: 30, water: 'balanced', moccamasterMode: 'standard' })

    expect(html).toContain('Режим Moccamaster')
    expect(html).toContain('С ручным предсмачиванием')
    expect(html).toContain('Штатный цикл без предсмачивания')
    expect(html.match(/checked=""/g)).toHaveLength(1)
    expect(html).toContain('Штатный цикл без ручного предсмачивания. Всю воду по рецепту налей в резервуар.')
    expect(html).not.toContain('Этот рецепт включает ручное предсмачивание.')
  })

  it('keeps the experiment note for the manual prewet plan', () => {
    const html = renderBean(bean, { beanId: 'bean-1', method: 'moccamaster', dose: 30, water: 'balanced', moccamasterMode: 'manual-prewet' })

    expect(html).toContain('Этот рецепт включает ручное предсмачивание. Вода предсмачивания входит в общий объём.')
    expect(html).toContain('Ручное предсмачивание — эксперимент BrewMate, не требование производителя.')
    expect(html).not.toContain('Всю воду по рецепту налей в резервуар.')
  })
})

describe('BeanView saved profile source trial', () => {
  const bean: BeanProfile = { id: 'bean-1', name: 'Эфиопия', roastDate: '2026-10-01', createdAt: 0 }
  const grinder = { id: 'comandante-c40' }
  const baseline: BrewLog = {
    id: 'baseline', title: 'Исходная чашка', method: 'v60',
    beanId: bean.id, beanRoastDate: bean.roastDate, grind: { grinder, size: 'medium' },
    doseG: 15, waterG: 240, tempC: 93, steps: [{ duration: 180, pourTo: 240 }],
    durationS: 180, startedAt: 1, createdAt: 1,
  }
  const trial: BrewLog = {
    ...baseline, id: 'trial/3', title: 'Проба 3', grind: { grinder, size: 'medium_coarse' },
    trial: { sourceLogId: baseline.id, variable: 'grind', baselineTaste: 'sour' },
  }
  const otherTrial = { ...trial, id: 'trial/2' }
  const sourceLink = /<a\b[^>]* href="#\/journal\/trial%2F3"[^>]*>Открыть пробу в журнале<\/a>/
  const missingCopy = 'Проба, по которой сохранён профиль, недоступна на этом устройстве.'
  const referenceCopy = 'Сохранённый профиль — только ориентир.'
  const legacyApply = 'Использовать этот профиль для рецепта'

  function renderSavedProfile(history: BrewLog[], sourceLogId = trial.id): string {
    const saved: DialInProfile = {
      id: 'profile-1', grinderId: grinder.id, method: trial.method,
      beanId: bean.id, roastDate: bean.roastDate, sourceLogId,
      doseG: trial.doseG, waterG: trial.waterG, tempC: trial.tempC, steps: trial.steps,
      positiveTrials: 3, totalTrials: 3, savedAt: 1,
    }
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => key === DIAL_IN_PROFILES_KEY ? JSON.stringify([saved]) : null,
    })
    return renderBean(bean, { beanId: bean.id, method: 'v60', dose: 15, water: null }, history, { grinder, calibration: {} })
  }

  afterEach(() => vi.unstubAllGlobals())

  it('links to the exact source trial, not its baseline or another trial', () => {
    const html = renderSavedProfile([baseline, otherTrial, trial])

    expect(html).toMatch(sourceLink)
    expect(html).not.toContain(missingCopy)
    expect(html).not.toContain('href="#/journal/baseline"')
    expect(html).not.toContain('href="#/journal/trial%2F2"')
    expect(html).toContain(referenceCopy)
    expect(html).not.toContain(legacyApply)
  })

  it('still links to the source trial when its baseline is missing', () => {
    const html = renderSavedProfile([trial])
    expect(html).toMatch(sourceLink)
    expect(html).toContain(referenceCopy)
    expect(html).not.toContain(legacyApply)
  })

  it.each([
    ['is absent', [baseline, otherTrial], trial.id],
    ['is not a trial', [{ ...baseline, id: trial.id }, otherTrial], trial.id],
    ['has an empty ID', [{ ...trial, id: '' }], ''],
    ['has a malformed Unicode ID', [{ ...trial, id: '\uD800' }], '\uD800'],
  ] as const)('shows a reason without a replacement link when the source %s', (_case, history, sourceLogId) => {
    const html = renderSavedProfile([...history], sourceLogId)

    expect(html).toContain(missingCopy)
    expect(html).not.toContain('Открыть пробу в журнале')
    expect(html).not.toContain('href="#/journal/')
    expect(html).toContain(referenceCopy)
    expect(html).not.toContain(legacyApply)
  })
})

describe('saved roaster plan grind', () => {
  it.each([
    ['medium', 'средний'],
    [undefined, 'Не указан'],
  ] as const)('keeps %s independent from the starter calibration', (size, expected) => {
    const bean = { id: 'lot-a', name: 'Киву', createdAt: 1 }
    const recipe: Recipe = {
      id: 'roaster', beanId: bean.id, title: 'Киву V60', method: 'v60',
      doseG: 15, waterG: 245, tempC: 92, createdAt: 1,
      steps: [{ duration: 45, pourTo: 40 }, { duration: 90, pourTo: 245 }],
      grind: size ? { size } : undefined,
    }
    recipe.roasterSource = makeRoasterSource(recipe, 'https://roaster.example/kivu')
    const html = renderToStaticMarkup(<BeanView bean={bean} recipes={[recipe]} history={[]}
      profile={{ grinder: { id: 'comandante-c40' }, calibration: { medium: '27 кликов' } }}
      selection={{ beanId: bean.id, method: 'v60', dose: 15, water: null }}
      onChange={() => undefined} onBack={() => undefined} onMakeRecipe={() => undefined}
      onRepeatSameLot={() => undefined} onOpenRoaster={() => undefined}
      onOpenGrinder={() => undefined} onOpenGrindHelp={() => undefined} onOpenAI={() => undefined}
    />)
    expect(html).toContain('Помол по рецепту обжарщика')
    expect(html).toContain(`-source-grind">${expected}</strong>`)
    expect(html).toMatch(/-source-grind">[^<]+<\/strong><\/p><button[^>]*aria-describedby="[^"]+-source-grind"/)
    expect(html).toContain('Заварить по рецепту обжарщика')
  })
})
