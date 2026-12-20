import { formatBeanElevation } from './beanFacts'
import type { Locale } from '../i18n/firstBagMessages'

type Copy = { ru: string; en: string }
type Reference = { title: Copy; text: Copy; source: string }
export type GlossaryInput = { process?: string; variety?: string; origin?: string; elevationM?: unknown }

const processingSource = 'https://pmc.ncbi.nlm.nih.gov/articles/PMC10981654/'
const contextSource = 'https://pubmed.ncbi.nlm.nih.gov/29433216/'
const varietyCatalog = 'https://worldcoffeeresearch.org/resources/coffee-varieties-catalog'
const processes = new Map<string, Reference>([
  ['washed', {
    title: { ru: 'Мытая обработка', en: 'Washed processing' },
    text: { ru: 'Перед сушкой с зерна удаляют кожицу и мякоть ягоды. Термин описывает обработку, а не гарантирует вкус этой партии.',
      en: 'The fruit skin and pulp are removed before drying. The term describes processing, not a guaranteed flavour for this lot.' },
    source: processingSource,
  }],
  ['natural', {
    title: { ru: 'Натуральная обработка', en: 'Natural processing' },
    text: { ru: 'Кофе сушат в целой ягоде. По названию метода нельзя узнать, насколько фруктовой или ферментной будет эта чашка.',
      en: 'The coffee dries inside the whole cherry. The process name alone does not determine the fruit or fermentation notes of this cup.' },
    source: processingSource,
  }],
  ['honey', {
    title: { ru: 'Обработка хани', en: 'Honey processing' },
    text: { ru: 'Кожицу снимают, а при сушке оставляют часть липкого слоя вокруг зерна. Название не означает, что в кофе добавили мёд.',
      en: 'The skin is removed and some sticky fruit layer remains during drying. The name does not mean honey was added.' },
    source: processingSource,
  }],
])

const varieties = new Map<string, Reference>([
  ['bourbon', {
    title: { ru: 'Bourbon', en: 'Bourbon' },
    text: { ru: 'Разновидность арабики. Каталог описывает её агрономические свойства и потенциал качества, а не вкус конкретной пачки.',
      en: 'An Arabica variety. The catalogue describes agronomic traits and quality potential, not the flavour of this particular bag.' },
    source: 'https://varieties.worldcoffeeresearch.org/varieties/bourbon',
  }],
  ['caturra', {
    title: { ru: 'Caturra', en: 'Caturra' },
    text: { ru: 'Компактная разновидность арабики. Размер растения не подсказывает градусы воды или настройку помола.',
      en: 'A compact Arabica variety. Plant stature does not establish water temperature or grind setting.' },
    source: 'https://varieties.worldcoffeeresearch.org/varieties/caturra',
  }],
])

export function beanGlossary(input: GlossaryInput, locale: Locale) {
  const available: Reference[] = []
  const process = processes.get(input.process ?? '')
  if (process) available.push(process)
  const variety = input.variety?.trim()
  if (variety) {
    available.push(varieties.get(variety.normalize('NFKC').toLowerCase()) ?? {
      title: { ru: 'Разновидность: ' + variety, en: 'Variety: ' + variety },
      text: { ru: 'В локальном справочнике пока нет точного совпадения. Оставляем твою запись и не угадываем другую разновидность.',
        en: 'The offline glossary has no exact match yet. Your entry is kept without guessing another variety.' },
      source: varietyCatalog,
    })
  }
  const altitude = formatBeanElevation(input.elevationM)
  const origin = input.origin?.trim()
  if (altitude || origin) {
    const facts = [origin, altitude ? altitude + (locale === 'ru' ? ' м' : ' m') : ''].filter(Boolean).join(' · ')
    available.push({
      title: { ru: 'Происхождение и высота', en: 'Origin and elevation' },
      text: { ru: facts + '. Терруар — условия выращивания, не только страна или высота. Влияние высоты может меняться с затенением и обработкой.',
        en: facts + '. Terroir describes growing conditions, not just country or elevation. The relationship with elevation can vary with shade and processing.' },
      source: contextSource,
    })
  }
  return available.map(({ title, text, source }) => ({ title: title[locale], text: text[locale], source }))
}
