import { useId, useRef, useState } from 'react'
import type { GrinderProfile } from './types'
import { METHODS } from './beans/engine'
import { isApproximateSetting } from './grind/setting'
import { sameGrinderProfile } from './grinders/grind'
import { findGrinder, searchGrinders } from './grinders/catalog'
import { GRIND_SIZES, SIZE_LABEL } from './grinders/size'
import type { GrindSize } from './grinders/size'
import { getGrinderScale } from './grinders/presets'
import { factoryCalibration, GRINDER_KEY, hasCalibration, withGrinder, withRedClix } from './grinders/profile'
import { stableJson } from './sync/merge'
import { GrinderConverter } from './GrinderConverter'
import { clickableProps } from './a11y'
import './grinderSettings.css'

// Which ranges BrewMate plans each method on by default; not a grinder measurement.
const methodsFor = (size: GrindSize) => Object.values(METHODS).filter(m => m.size === size).map(m => m.label).join(', ')

// What the dial itself counts in; an unknown model or a custom grinder keeps the owner's own notation.
const SCALE_WORD: Record<string, string> = { 'кл.': 'клики', 'дел.': 'деления', 'ст.': 'ступени', 'об.': 'обороты', 'мкм': 'микрометры' }

export function GrinderSettings({ profile, confirmedRaw, onChange, onBack, onOpenGrindHelp }: {
  profile: GrinderProfile
  confirmedRaw: string | null | undefined
  onChange: (p: GrinderProfile) => boolean
  onBack: () => void
  onOpenGrindHelp: () => void
}) {
  const [catalogOpen, setCatalogOpen] = useState(false)
  const [size, setSize] = useState<GrindSize>('medium_fine')
  const focusHeading = useRef(false)
  const valueInput = useRef<HTMLInputElement>(null)
  const sizeId = useId()
  const searchId = useId()
  const customId = useId()
  const [q, setQ] = useState('')
  const [custom, setCustom] = useState('')
  const [transfer, setTransfer] = useState(false)
  const [nameDraft, setNameDraft] = useState<{ label: string; profile: string; raw: string | null | undefined }>()
  const [nameError, setNameError] = useState('')
  const [modeError, setModeError] = useState('')

  const current = profile.grinder
    ? (findGrinder(profile.grinder.id)?.label ?? profile.grinder.label ?? profile.grinder.id)
    : null
  const results = searchGrinders(q, 8)
  const isComandante = findGrinder(profile.grinder?.id)?.id === 'comandante-c40'
  const hasPreset = Boolean(getGrinderScale(profile.grinder?.id))

  const setGrinder = (id: string, label: string) => {
    setModeError('')
    if (id !== 'custom' && profile.grinder?.id === id) return
    // Two different custom names are two different grinders.
    const otherCustom = id === 'custom' && profile.grinder?.id === 'custom' && profile.grinder.label !== label
    const next = otherCustom ? { calibration: {}, grinder: { id, label } } : withGrinder(profile, id, label)
    // Values without a grinder (after a reset) are dropped by the choice too, so ask.
    if ((profile.grinder?.id !== id || otherCustom) && hasCalibration(profile)
      && !window.confirm('Настройки помола прежней кофемолки будут сброшены. Продолжить?')) return
    focusHeading.current = true
    if (!onChange(next)) { focusHeading.current = false; return }
    setCatalogOpen(false); setNameDraft(undefined); setNameError('')
    setQ(''); setCustom('')
  }

  const setCal = (size: GrindSize, value: string) => {
    setModeError('')
    const calibration = { ...profile.calibration }
    if (value.trim()) calibration[size] = value
    else delete calibration[size]
    onChange({ ...profile, calibration })
  }

  const fillDefaults = () => {
    setModeError('')
    if (!profile.grinder?.id) return
    if (hasCalibration(profile)
      && !window.confirm('Твои настройки будут заменены ориентировочными значениями для этой модели. Заменить?')) return
    onChange({ ...profile, calibration: factoryCalibration(profile.grinder.id, profile.redClix) })
  }

  const reset = () => {
    setModeError('')
    if (!window.confirm(`Отключить кофемолку «${profile.grinder?.label ?? current}»? Рецепты и записи не изменятся. Настройки помола останутся здесь, но сбросятся при выборе модели.`)) return
    if (!onChange({ ...profile, grinder: undefined, redClix: undefined })) return
    setCatalogOpen(false); cancelName(); setQ(''); setCustom('')
  }

  const model = findGrinder(profile.grinder?.id)
  const connected = sameGrinderProfile(profile.grinder, profile.grinder)
  const isModelName = (name: string) => !!model && [model.id, model.label, ...(model.aliases ?? [])]
    .some(x => x.toLowerCase() === name.trim().toLowerCase())
  const value = profile.calibration[size] ?? ''
  const drogheria = profile.grinder?.id === 'eureka-drogheria'
  const unit = drogheria ? 'дел.' : getGrinderScale(profile.grinder?.id)?.unit
  const scaleWord = (unit && SCALE_WORD[unit]) || 'как на твоей шкале'
  const filled = GRIND_SIZES.filter(s => profile.calibration[s])
  const headingRef = (el: HTMLHeadingElement | null) => {
    if (el && focusHeading.current) { focusHeading.current = false; el.focus() }
  }
  const cancelName = () => {
    setNameDraft(undefined)
    setNameError('')
  }
  const editName = (label: string) => {
    setNameError('')
    if (nameDraft) {
      setNameDraft({ ...nameDraft, label })
      return
    }
    // The raw witness and displayed profile belong to the same confirmed
    // snapshot; typing neither reads nor writes storage.
    setNameDraft({ label, profile: stableJson(profile), raw: confirmedRaw })
  }
  const applyName = () => {
    // A stored label without a profileId is a valid draft as it stands.
    const draft = nameDraft ?? (connected ? undefined : { label: profile.grinder?.label ?? '', profile: stableJson(profile), raw: confirmedRaw })
    if (!model || !draft) return
    const label = draft.label.trim()
    if (!label) return
    if (connected && label === profile.grinder?.label?.trim()) { cancelName(); return }
    let stillCurrent = false
    try {
      stillCurrent = draft.raw !== undefined && confirmedRaw === draft.raw &&
        localStorage.getItem(GRINDER_KEY) === draft.raw && stableJson(profile) === draft.profile
    } catch { /* unreadable storage cannot confirm a rename */ }
    if (!stillCurrent) {
      setNameError('Профиль кофемолки изменился. Отмени правку. Если данные изменены в другой вкладке, обнови страницу.')
      return
    }
    const drop = hasCalibration(profile)
    if (drop && !window.confirm('При смене профиля настройки помола будут сброшены. Продолжить?')) return
    focusHeading.current = !connected
    if (!onChange({ ...profile, grinder: { id: model.id, label, profileId: crypto.randomUUID() }, calibration: drop ? {} : profile.calibration })) {
      focusHeading.current = false
      setNameError('Не удалось применить имя. Черновик остался.')
      return
    }
    cancelName()
  }

  const toggleRedClix = () => {
    const next = withRedClix(profile, !profile.redClix)
    if (next === profile) {
      setModeError('Смена режима недоступна: настройки относятся к прежней шкале. Сначала сохрани и проверь копию: Настройки → Копия файлом → Скачать копию. Затем очисти поля настроек помола. Ничего не изменено.')
      return
    }
    if (!onChange(next)) {
      setModeError('Не удалось сменить режим. Настройки не изменены.')
      return
    }
    setModeError('')
    cancelName()
  }

  const catalog = <>
    <label className="small grinder-search-label" htmlFor={searchId}>Найти в каталоге</label>
    <input id={searchId} value={q} onChange={e => setQ(e.target.value)} placeholder="Comandante, Timemore…" />
    <div className="lotChips" style={{ flexWrap: 'wrap' }}>
      {results.map(g => (
        <button type="button" key={g.id} className={'chip' + (profile.grinder?.id === g.id ? ' on' : '')}
          onClick={() => setGrinder(g.id, g.label)}>{g.label}</button>
      ))}
      {results.length === 0 && <div className="small" style={{ margin: 0 }}>Такой нет в каталоге — добавь ниже.</div>}
    </div>
    <label className="small grinder-search-label" htmlFor={customId}>Нет в списке? Своя кофемолка</label>
    <div className="row">
      <input id={customId} value={custom} onChange={e => setCustom(e.target.value)} placeholder="Например, Kingrinder K6" />
      <button type="button" className="btn secondary grinder-add"
        disabled={!custom.trim()} onClick={() => setGrinder('custom', custom.trim())}>Добавить</button>
    </div>
  </>

  const draftName = (nameDraft?.label ?? (connected ? '' : profile.grinder?.label ?? '')).trim()
  const genericName = !!draftName && isModelName(draftName)
  const nameForm = <>
    <label>Имя профиля кофемолки
      <input maxLength={120} placeholder="Например, домашняя C40"
        value={nameDraft?.label ?? profile.grinder?.label ?? ''}
        onChange={event => editName(event.target.value)} />
    </label>
    {genericName && <p className="small">Это название модели. Дай своё, например «Домашняя».</p>}
    {(nameDraft || !connected) && <div className="lotChips" style={{ flexWrap: 'wrap' }}>
      <button type="button" className={connected ? 'chip' : 'btn'} disabled={!draftName || genericName} onClick={applyName}>{connected ? 'Применить имя' : 'Создать профиль'}</button>
      {nameDraft && <button type="button" className="chip" onClick={cancelName}>Отменить правку имени</button>}
    </div>}
    {nameError && <p className="small" role="alert">{nameError}</p>}
  </>

  return (
    <div className="grinder-settings">
      <button type="button" className="back" onClick={onBack}>← Назад</button>
      <h1>Моя кофемолка</h1>

      <section className="grinder-profile">
        {!current ? <>
          <h2 tabIndex={-1} ref={headingRef}>Выбери модель</h2>
          <p className="small">Потом дашь профилю своё имя и запишешь, что ставишь на шкале.</p>
          {catalog}
        </> : <>
          <h2 tabIndex={-1} ref={headingRef}>{connected ? profile.grinder?.label : current}</h2>
          {connected && <p className="small">{current}</p>}
          <p className="small">Шкала: {scaleWord}{profile.redClix ? ' · Red Clix включён' : ''}</p>
          {model && !connected && <>
            <p className="small">Создай личный профиль: по имени пробы V60 отличают твою кофемолку от такой же другой.{filled.length > 0 && ' Текущие настройки при этом сбросятся.'}</p>
            {nameForm}
          </>}
          {model && connected && <details className="grinder-rename">
            <summary>Изменить имя</summary>
            {nameForm}
            <p className="small">Другое имя создаёт новый профиль; возврат старого имени не возвращает прежний.</p>
          </details>}
        </>}
      </section>

      {current && <div className="grinder-tasks" role="group" aria-label="Задача">
        <button type="button" aria-pressed={!transfer} onClick={() => setTransfer(false)}>Моя настройка</button>
        <button type="button" aria-pressed={transfer} onClick={() => setTransfer(true)}>Перенести настройку</button>
      </div>}

      {current && transfer && <section className="grinder-calibration">
        <h2>Перенести настройку</h2>
        <GrinderConverter
          key={`${profile.grinder?.id} ${profile.redClix}`}
          transferTo={connected ? profile.grinder!.label! : current}
          defaultFrom={model?.id === 'comandante-c40' ? 'timemore-c3' : 'comandante-c40'}
          defaultTo={profile.grinder?.id}
          targetRedClix={profile.redClix}
        />
      </section>}

      {(current || filled.length > 0) && !(current && transfer) && <section className="grinder-calibration">
        <h2>Настройки помола</h2>
        <label className="small grinder-search-label" htmlFor={sizeId}>Что настраиваем</label>
        <select id={sizeId} value={size} onChange={e => setSize(e.target.value as GrindSize)}>
          {GRIND_SIZES.map(s => <option key={s} value={s}>{[SIZE_LABEL[s], methodsFor(s)].filter(Boolean).join(' · ')}</option>)}
        </select>
        <div className="grinder-dial">
          {/* A dial face, deliberately without ticks or a pointer: the real range is not known. */}
          <svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="46" pathLength="100" /></svg>
          <label>
            <span className="lbl">{SIZE_LABEL[size]}</span>
            <input key={size} ref={valueInput} value={value} maxLength={80} aria-label={SIZE_LABEL[size]} aria-describedby={`${sizeId}-unit`} onChange={e => setCal(size, e.target.value)}
              placeholder={drogheria ? 'напр. 6.1' : unit === 'кл.' ? 'напр. 22' : 'как на шкале'} />
            <span className="grinder-unit" id={`${sizeId}-unit`}>{scaleWord}</span>
          </label>
        </div>
        <p className="small" aria-live="polite">{!current ? 'Кофемолка не выбрана: значения сохранены, но в рецепты не подставляются. Выбор модели их сбросит.'
          : !value ? 'Пока пусто. Впиши свою настройку, как считаешь её на кофемолке.'
          : isApproximateSetting(value) ? '«≈» или «~» — ориентир без замеров: в рецепт не подставляется.'
            : 'Твоя настройка: BrewMate предлагает её в рецептах этого уровня.'}</p>
        {filled.length > 0 && <>
          <h3>Сохранено</h3>
          <ul className="grinder-saved">
            {filled.map(s => <li key={s}>
              <button type="button" aria-current={s === size || undefined}
                onClick={() => { setSize(s); requestAnimationFrame(() => valueInput.current?.focus()) }}>
                <span>{SIZE_LABEL[s]}{methodsFor(s) && <small>{methodsFor(s)}</small>}</span>
                <b>{profile.calibration[s]}</b>
              </button>
            </li>)}
          </ul>
        </>}
      </section>}

      {current && <details className="grinder-more grinder-catalog" open={catalogOpen}
        onToggle={event => setCatalogOpen(event.currentTarget.open)}>
        <summary>Сменить кофемолку</summary>
        {catalog}
        <button type="button" className="btn secondary" onClick={reset}>Сбросить кофемолку</button>
      </details>}

      <details className="grinder-more grinder-tools">
        <summary>Инструменты и проверка</summary>
        {hasPreset && <button type="button" className="btn secondary" onClick={fillDefaults}>Подставить ориентиры</button>}
        {isComandante && <>
          <button type="button" className="btn secondary" aria-pressed={!!profile.redClix} onClick={toggleRedClix}>
            {profile.redClix ? 'Red Clix включён (клики ×2)' : 'Red Clix выключен'}
          </button>
          {modeError && <p className="small" role="alert">{modeError}</p>}
        </>}
        <div className="card grinder-photo-action" {...clickableProps(onOpenGrindHelp)}>
          <div className="grow">
            <div>Проверить помол по фото и ситам</div>
            <div className="meta">Размер по фото — ориентир без калибровки. Ситовые фракции можно сохранить отдельно.</div>
          </div>
        </div>
      </details>
    </div>
  )
}
