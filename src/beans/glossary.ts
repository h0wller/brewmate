import { formatBeanElevation } from './beanFacts'
import type { Locale } from '../i18n/firstBagMessages'
import { bundledGlossary } from './glossarySnapshot'

export type GlossaryInput = { process?: string; variety?: string; origin?: string; elevationM?: unknown }

const varietyCatalog = 'https://worldcoffeeresearch.org/resources/coffee-varieties-catalog'

export function beanGlossary(input: GlossaryInput, locale: Locale, { entries } = bundledGlossary) {
  const available = []
  const process = entries.get('process:' + input.process)
  if (process) available.push(process)
  const variety = input.variety?.trim()
  if (variety) {
    available.push(entries.get('variety:' + variety.normalize('NFKC').toLowerCase()) ?? {
      id: 'unknown', title: { ru: 'Разновидность: ' + variety, en: 'Variety: ' + variety },
      text: { ru: 'В локальном справочнике пока нет точного совпадения. Оставляем твою запись и не угадываем другую разновидность.',
        en: 'The offline glossary has no exact match yet. Your entry is kept without guessing another variety.' },
      source: varietyCatalog,
    })
  }
  const altitude = formatBeanElevation(input.elevationM)
  const origin = input.origin?.trim()
  if (altitude || origin) {
    const facts = [origin, altitude ? altitude + (locale === 'ru' ? ' м' : ' m') : ''].filter(Boolean).join(' · ')
    const context = entries.get('origin')!
    available.push({ ...context, text: { ru: facts + '. ' + context.text.ru, en: facts + '. ' + context.text.en } })
  }
  return available.map(({ id, title, text, source }) => ({ id, title: title[locale], text: text[locale], source }))
}
