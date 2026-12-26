import { useState } from 'react'
import type { GrinderProfile } from './types'
import { findGrinder, searchGrinders } from './grinders/catalog'
import { GRIND_SIZES, SIZE_LABEL } from './grinders/size'
import type { GrindSize } from './grinders/size'
import { getGrinderScale } from './grinders/presets'
import { factoryCalibration, GRINDER_KEY, hasCalibration, withGrinder, withRedClix } from './grinders/profile'
import { stableJson } from './sync/merge'
import { GrinderConverter } from './GrinderConverter'
import { clickableProps } from './a11y'

export function GrinderSettings({ profile, confirmedRaw, onChange, onBack, onOpenGrindHelp }: {
  profile: GrinderProfile
  confirmedRaw: string | null | undefined
  onChange: (p: GrinderProfile) => boolean
  onBack: () => void
  onOpenGrindHelp: () => void
}) {
  const [q, setQ] = useState('')
  const [custom, setCustom] = useState('')
  const [showConverter, setShowConverter] = useState(false)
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
    if (profile.grinder && profile.grinder.id !== id && hasCalibration(profile)
      && !window.confirm('Настройки помола прежней кофемолки будут сброшены. Продолжить?')) return
    onChange(withGrinder(profile, id, label))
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

  const model = findGrinder(profile.grinder?.id)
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
    if (!model || !nameDraft) return
    const label = nameDraft.label.trim()
    if (!label) return
    if (label === profile.grinder?.label?.trim()) { cancelName(); return }
    let stillCurrent = false
    try {
      stillCurrent = nameDraft.raw !== undefined && confirmedRaw === nameDraft.raw &&
        localStorage.getItem(GRINDER_KEY) === nameDraft.raw && stableJson(profile) === nameDraft.profile
    } catch { /* unreadable storage cannot confirm a rename */ }
    if (!stillCurrent) {
      setNameError('Профиль кофемолки изменился. Отмени правку. Если данные изменены в другой вкладке, обнови страницу.')
      return
    }
    const reset = hasCalibration(profile)
    if (reset && !window.confirm('При смене профиля настройки помола будут сброшены. Продолжить?')) return
    if (!onChange({ ...profile, grinder: { id: model.id, label, profileId: crypto.randomUUID() }, calibration: reset ? {} : profile.calibration })) {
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

  return (
    <div>
      <button className="back" onClick={onBack}>← Назад</button>
      <h1>Моя кофемолка 🔧</h1>

      <div className="card" {...clickableProps(onOpenGrindHelp)}>
        <div className="grow">
          <div>📷 Проверить помол по фото</div>
          <div className="meta">Приложение измерит частицы и скажет, крупнее или мельче; по замерам выучит твою шкалу</div>
        </div>
        <span style={{ color: '#4b8ef1', fontSize: 14 }}>открыть →</span>
      </div>

      <div className="card" style={{ cursor: 'default', display: 'block' }}>
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <div className="grow">
            <div>{current ?? 'Не выбрана'}</div>
            <div className="meta">
              {current ? 'Рецепты и рекомендации будут подставлять твои настройки' : 'Выбери из списка или добавь свою'}
            </div>
          </div>
          {current && (
            <button className="x" aria-label="Сбросить кофемолку"
              onClick={() => { setModeError(''); onChange({ ...profile, grinder: undefined, redClix: undefined }) }}>×</button>
          )}
        </div>
        {model && <>
          <label>Имя профиля кофемолки
            <input maxLength={120} placeholder="Например, домашняя C40"
              value={nameDraft?.label ?? profile.grinder?.label ?? ''}
              onChange={event => editName(event.target.value)} />
          </label>
          <span className="small">Для проб V60 задайте имя перед сохранением рецепта. Применение другого имени создаёт новый профиль, даже если вернуть прежнее имя.</span>
          {nameDraft && <div className="lotChips" style={{ flexWrap: 'wrap' }}>
            <button type="button" className="chip" disabled={!nameDraft.label.trim()} onClick={applyName}>Применить имя</button>
            <button type="button" className="chip" onClick={cancelName}>Отменить правку имени</button>
          </div>}
          {nameError && <p className="small" role="alert">{nameError}</p>}
        </>}
        {isComandante && (
          <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid #2c2c31' }}>
            <button
              type="button"
              className={'chip' + (profile.redClix ? ' on' : '')}
              onClick={toggleRedClix}
            >
              {profile.redClix ? '🔴 Red Clix включен (клики ×2)' : '⚪️ Red Clix (удваивает клики)'}
            </button>
            {modeError && <p className="small" role="alert">{modeError}</p>}
          </div>
        )}
      </div>

      <div style={{ margin: '12px 0' }}>
        <button
          type="button"
          className="btn secondary"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, margin: 0 }}
          onClick={() => setShowConverter(s => !s)}
        >
          🔄 {showConverter ? 'Скрыть конвертер помола' : 'Конвертер помола (ориентировочно)'}
        </button>
        {showConverter && (
          <div style={{ marginTop: 10 }}>
            <GrinderConverter
              defaultTo={profile.grinder?.id}
              targetRedClix={profile.redClix}
              onClose={() => setShowConverter(false)}
            />
          </div>
        )}
      </div>

      <div className="small">Найти в каталоге</div>
      <input value={q} onChange={e => setQ(e.target.value)} placeholder="Comandante, Timemore, 1Zpresso…" />
      <div className="lotChips" style={{ flexWrap: 'wrap' }}>
        {results.map(g => (
          <button key={g.id} className={'chip' + (profile.grinder?.id === g.id ? ' on' : '')}
            onClick={() => setGrinder(g.id, g.label)}>{g.label}</button>
        ))}
        {results.length === 0 && <div className="small" style={{ margin: 0 }}>Такой нет в каталоге — добавь ниже.</div>}
      </div>

      <div className="small">Нет в списке? Своя кофемолка</div>
      <div className="row">
        <input value={custom} onChange={e => setCustom(e.target.value)} placeholder="Название, например Kingrinder K6" />
        <button className="btn secondary" style={{ width: 'auto', margin: 0, padding: '10px 14px' }}
          disabled={!custom.trim()} onClick={() => setGrinder('custom', custom.trim())}>Добавить</button>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', margin: '14px 0 6px' }}>
        <div className="small" style={{ margin: 0 }}>Твои настройки для каждого уровня помола</div>
        {hasPreset && (
          <button
            type="button"
            className="chip"
            style={{ background: '#2c2c31', color: '#4b8ef1', fontSize: 13, padding: '4px 10px' }}
            onClick={fillDefaults}
          >
            ⚡️ Подставить ориентиры
          </button>
        )}
      </div>
      <div className="small" style={{ marginTop: 0 }}>
        У разных моделей разные шкалы и жернова, поэтому точный перевод между кофемолками невозможен.
        Впиши, что ставишь на своей для каждого уровня — BrewMate подставит это в рецепты и рекомендации.
        Для известных моделей есть ориентиры («≈»): это усреднённые значения без замеров, твои настройки всегда главнее.
        Заполнять все уровни не обязательно.
      </div>
      {GRIND_SIZES.map(size => (
        <div className="attrRow" key={size}>
          <span className="lbl">{SIZE_LABEL[size]}</span>
          <input style={{ width: 150, minHeight: 44, color: 'var(--bmux-text)', background: 'var(--bmux-surface)' }} value={profile.calibration[size] ?? ''}
            onChange={e => setCal(size, e.target.value)} aria-label={SIZE_LABEL[size]} placeholder={profile.grinder?.id === 'eureka-drogheria'
              ? 'Деления шкалы' : getGrinderScale(profile.grinder?.id)?.unit === 'кл.' ? 'напр. 22 клика' : 'Своя настройка'} />
        </div>
      ))}
    </div>
  )
}
