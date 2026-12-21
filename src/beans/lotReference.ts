import type { BrewKnowledgeSource } from './knowledge'

/**
 * Facts about a specific coffee lot, kept apart from BrewMate's brew engine.
 * A lot page describes the coffee; it does not set dose, temperature or grind.
 */
export type LotFactOrigin = 'roaster' | 'label' | 'user'

export interface LotFact {
  key: string
  label: string
  value: string
  origin: LotFactOrigin
}

export interface LotReference {
  id: string
  roaster: string
  lot: string
  aliases: string[]
  source: BrewKnowledgeSource & { fetchedAt: string }
  facts: LotFact[]
  /** The roaster's own wording for brewing. Not a BrewMate roast level. */
  brewing: 'для фильтра'
  roasterSwitchRecipe: 'none-found'
  notes: string[]
}

const mukera: LotReference = {
  id: 'tasty-coffee-ethiopia-mukera-anaerobic',
  roaster: 'Tasty Coffee',
  lot: 'Эфиопия Мукера Анаэробный',
  aliases: ['Tasty Coffee Эфиопия Мукера Анаэробный'],
  source: {
    title: 'Эфиопия Мукера Анаэробный',
    publisher: 'Tasty Coffee',
    url: 'https://shop.tastycoffee.ru/coffee/ethiopia-mukera-anaerobic',
    fetchedAt: '2026-12-21',
  },
  facts: [
    { key: 'region', label: 'Регион', value: 'Гедеб', origin: 'roaster' },
    { key: 'process', label: 'Обработка', value: 'Натуральный фанки (анаэробная натуральная ферментация)', origin: 'roaster' },
    { key: 'variety', label: 'Разновидность', value: 'Местные', origin: 'roaster' },
    { key: 'elevation', label: 'Высота', value: '2000–2200 м', origin: 'roaster' },
    { key: 'harvest', label: 'Урожай', value: '2024', origin: 'roaster' },
    { key: 'cupping', label: 'Каппинг-оценка Q-грейдера', value: '88', origin: 'roaster' },
    { key: 'caffeine', label: 'Кофеин', value: '0,9–1,7%', origin: 'roaster' },
    { key: 'tasting', label: 'Вкусовые ноты обжарщика', value: 'Ананас, манго, ежевика, ликёрная конфета', origin: 'roaster' },
  ],
  brewing: 'для фильтра',
  roasterSwitchRecipe: 'none-found',
  notes: [
    'Страница лота не подтверждает рецепт Hario Switch; фильтр — способ приготовления, а не степень обжарки.',
  ],
}

const mukeraSoaking: LotReference = {
  id: 'tasty-coffee-ethiopia-mukera-soaking',
  roaster: 'Tasty Coffee',
  lot: 'Эфиопия Мукера Соакинг',
  aliases: ['Tasty Coffee Эфиопия Мукера Соакинг'],
  source: {
    title: 'Эфиопия Мукера Соакинг',
    publisher: 'Tasty Coffee',
    url: 'https://shop.tastycoffee.ru/coffee/ethiopia-mukera-soaking',
    fetchedAt: '2026-12-21',
  },
  facts: [
    { key: 'region', label: 'Регион', value: 'Гедео', origin: 'roaster' },
    { key: 'process', label: 'Обработка', value: 'Натуральный фанки · замачивание целых ягод 180 часов', origin: 'roaster' },
    { key: 'variety', label: 'Разновидность', value: 'Местные', origin: 'roaster' },
    { key: 'station', label: 'Станция обработки', value: 'Идидо', origin: 'roaster' },
    { key: 'elevation', label: 'Высота', value: '2000–2200 м', origin: 'roaster' },
    { key: 'harvest', label: 'Урожай', value: '2026', origin: 'roaster' },
  ],
  brewing: 'для фильтра',
  roasterSwitchRecipe: 'none-found',
  notes: ['Руководство со страницы лота описывает Clever, не рецепт Hario Switch для этой партии.'],
}

const LOT_REFERENCES: readonly LotReference[] = [mukera, mukeraSoaking]

/** Case, ё/е and repeated whitespace do not distinguish lot names. */
export function normalizeLotName(name: string): string {
  return name.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim()
}

/** An exact normalized match only: an unknown or ambiguous name is not guessed. */
export function findLotReference(name: string, references: readonly LotReference[] = LOT_REFERENCES): LotReference | undefined {
  const wanted = normalizeLotName(name)
  if (!wanted) return undefined
  const matches = references.filter(reference =>
    [reference.lot, ...reference.aliases].some(alias => normalizeLotName(alias) === wanted))
  return matches.length === 1 ? matches[0] : undefined
}
