import { useEffect, useState } from 'react'
import { cachedGlossary, checkGlossary } from './glossarySnapshot'
import { beanGlossary, type GlossaryInput } from './glossary'
import type { Locale } from '../i18n/firstBagMessages'

export function BeanGlossary({ facts, locale = 'ru' }: { facts: GlossaryInput; locale?: Locale }) {
  const [snapshot, setSnapshot] = useState(cachedGlossary)
  useEffect(() => {
    let active = true
    checkGlossary()?.then(next => { if (active) setSnapshot(next) })
    return () => { active = false }
  }, [])
  const entries = beanGlossary(facts, locale, snapshot)
  if (!entries.length) return null
  return <details className="bean-glossary" lang={locale}>
    <summary>{locale === 'en' ? 'What these details mean' : 'Что означают эти данные'}</summary>
    <dl>{entries.map(entry => <div key={entry.id}>
      <dt>{entry.title}</dt>
      <dd>{entry.text}{' '}
        <a href={entry.source} target="_blank" rel="noopener noreferrer"
          aria-label={(locale === 'en' ? 'Source: ' : 'Источник: ') + entry.title}>
          {locale === 'en' ? 'Source' : 'Источник'}
        </a>
      </dd>
    </div>)}</dl>
    <p className="small">{locale === 'en'
      ? 'This glossary does not set temperature or grind. Start with the suggested plan and change one variable after tasting.'
      : 'Справочник не выставляет градусы и помол. Начни со стартового плана и после чашки измени один параметр, если нужно.'}</p>
  </details>
}
