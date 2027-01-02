import { Fragment, type ReactNode } from 'react'
import './starterPlanSurface.css'

type Props = {
  title: string
  locale: 'ru' | 'en'
  subtitle: string
  facts: string
  grind: ReactNode
  water?: string
  mode?: string
  primaryDisabled: boolean
  onBrew: () => void
  onEdit?: () => void
  children: ReactNode
}

/** Presentation only. The caller retains all recipe computation, draft state and save guards. */
export function StarterPlanSurface({ title, locale, subtitle, facts, grind, water, mode, primaryDisabled, onBrew, onEdit, children }: Props) {
  const en = locale === 'en'
  return <section className="starter-recipe clean-starter-plan" lang={locale} aria-label={title}>
    <div className="clean-starter-instrument">
      <p className="clean-starter-eyebrow">{subtitle}</p>
      <h2>{title}</h2>
      <p className="starter-plan"><b>{facts.split(' · ').map((part, i) => <Fragment key={i}>{i > 0 && ' · '}<span>{part}</span></Fragment>)}</b></p>
      <p className="clean-starter-grind">{grind}</p>
      <p className="clean-starter-meta">{mode && <>{mode} · </>}{en ? 'Planned water: ' : 'Вода: '}{water ?? (en ? 'not selected' : 'не выбрана')}</p>
    </div>
    <div className="clean-starter-actions">
      <button type="button" className="btn" disabled={primaryDisabled} onClick={onBrew}>{en ? 'Brew' : 'Заварить'}</button>
      {onEdit && <button type="button" className="btn secondary" disabled={primaryDisabled} onClick={onEdit}>{en ? 'Create my own recipe' : 'Создать свой рецепт'}</button>}
    </div>
    {children}
  </section>
}
