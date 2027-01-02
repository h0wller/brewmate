import type { MethodKey } from './engine'

interface PresetEvidence {
  boundary: string
  source?: { label: string; url: string }
}

export const PRESET_DISCLAIMER = 'Стартовые параметры BrewMate — не измерение и не стандарт.'
export const PRESET_ADJUSTMENT_LIMIT = 'Поправки BrewMate по обжарке, возрасту и дозе — эвристики; приведённые источники не подтверждают их численные значения. Общая крупность не задаёт точные клики или размер частиц.'

/** Sources describe method-level guidance, not validation of the app's adjusted recipe. */
export const PRESET_EVIDENCE: Record<MethodKey, PresetEvidence> = {
  v60: {
    boundary: 'Hario UK: базовый ориентир 1:15–1:17, 92–94 °C и предсмачивание 30–45 с. Это не подтверждение всех шагов или общего времени рецепта BrewMate.',
    source: { label: 'Руководство Hario UK по V60', url: 'https://www.hario.co.uk/blogs/news/how-to-brew-coffee-with-hario-v60-coffee-dripper' },
  },
  'hario-switch': {
    boundary: 'По инструкции HARIO: 2 минуты настаивания, затем открой клапан. Граммовка, температура и длительность слива — ориентиры BrewMate.',
    source: { label: 'Инструкция HARIO для Switch', url: 'https://global.hario.com/pdf2021/2021catalog.pdf#page=22' },
  },
  drip: {
    boundary: 'Для конкретной капельной кофеварки эти параметры не проверены. Учитывай инструкцию устройства; ручное предсмачивание и подача воды могут быть недоступны.',
  },
  moccamaster: {
    boundary: 'Moccamaster: ориентир 55–60 г кофе на литр воды. Ручное предсмачивание — эксперимент BrewMate, не требование производителя. Температуру штатного залива задаёт кофеварка. 94 °C — ориентир стартового плана, не настройка машины и не измерение воды в корзине.',
    source: { label: 'Руководство Moccamaster по дозировке', url: 'https://us.moccamaster.com/blogs/blog/how-to-make-a-perfect-cup-of-coffee-with-a-moccamaster' },
  },
  french: {
    boundary: 'Bodum (CHAMBORD): ориентир 92–96 °C, крупный помол и 4 минуты настаивания. Массовая пропорция 1:15 и остальные шаги — выбор BrewMate, а не точная копия инструкции.',
    source: { label: 'Инструкция Bodum CHAMBORD', url: 'https://www.bodum.com/es/es/1928-913-2-chambord' },
  },
  aero: {
    boundary: 'AeroPress предлагает начинать с 80 °C для тёмной и 85 °C для средней и светлой обжарки. Базовые 90 °C, пропорция и шаги BrewMate — отдельный стартовый вариант.',
    source: { label: 'Рекомендации AeroPress по температуре', url: 'https://help.aeropress.com/en-US/whats-the-optimal-brewing-temperature-for-aeropress-coffee-makers-123212' },
  },
  cupping: {
    boundary: 'SCA 102-2024 задаёт 93 ± 3 °C и отдельные требования к чашкам, помолу, воде и оценке. Соответствие отдельных параметров не означает соблюдение полного протокола; вместимость чашки не равна массе налитой воды.',
    source: { label: 'SCA 102-2024, разделы 5–7', url: 'https://static1.squarespace.com/static/69fdd798dd17f065f214726e/t/6a56754db5794c71f982106c/1784051021152/AW_SCA-102_Sample-Preparation_28.10.24_Secured.pdf' },
  },
}
