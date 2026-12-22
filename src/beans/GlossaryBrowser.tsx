import { useEffect, useId, useState } from 'react'
import { cachedGlossary, checkGlossary } from './glossarySnapshot'
import { searchGlossary, groupByCategory } from './glossarySearch'
import type { Locale } from '../i18n/firstBagMessages'
import './glossaryBrowser.css'

const messages = {
  ru: { title: 'Справочник кофейных знаний', search: 'Поиск по названию', hint: 'Например, SL-28', varieties: 'Разновидности', processes: 'Обработка', origins: 'Происхождение', other: 'Другое', source: 'Источник', noResults: 'Ничего не найдено. Проверьте написание.', count: 'Записей', back: '← Назад', intro: 'Сведения об обработке и разновидностях. Это не рецепт и не прогноз вкуса конкретной чашки.' },
  en: { title: 'Coffee Knowledge Reference', search: 'Search by name', hint: 'For example, SL-28', varieties: 'Varieties', processes: 'Processing', origins: 'Origin', other: 'Other', source: 'Source', noResults: 'Nothing found. Check the spelling.', count: 'Entries', back: '← Back', intro: 'Reference information on processing and varieties, not a recipe or a prediction of this cup’s flavour.' },
} as const

export function GlossaryBrowser({ locale, onBack }: { locale: Locale; onBack: () => void }) {
  const m = messages[locale]
  const searchId = useId()
  const [query, setQuery] = useState('')
  const [snapshot, setSnapshot] = useState(cachedGlossary)
  useEffect(() => {
    let active = true
    checkGlossary()?.then(next => { if (active) setSnapshot(next) })
    return () => { active = false }
  }, [])
  const results = query.trim() ? searchGlossary(query, snapshot) : [...snapshot.entries.values()]
  const groups = groupByCategory(results)
  return <div className="glossary-browser" lang={locale}>
    <button className="btn secondary glossary-back" type="button" onClick={onBack}>{m.back}</button>
    <h1>{m.title}</h1>
    <p className="glossary-intro">{m.intro}</p>
    <div role="search" className="glossary-search">
      <label htmlFor={searchId}>{m.search}</label>
      <input id={searchId} type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={m.hint} />
    </div>
    <p className="glossary-status" role="status">{results.length ? `${m.count}: ${results.length}` : m.noResults}</p>
    {(Object.keys(groups) as (keyof typeof groups)[]).map(key => groups[key].length > 0 && <section key={key}>
      <h2>{m[key]}</h2>
      <ul>{groups[key].map(entry => <li key={entry.id}>
        <h3>{entry.title[locale]}</h3>
        <p>{entry.text[locale]}</p>
        <a href={entry.source} target="_blank" rel="noopener noreferrer" aria-label={`${m.source}: ${entry.title[locale]}`}>{m.source} ↗</a>
      </li>)}</ul>
    </section>)}
  </div>
}
