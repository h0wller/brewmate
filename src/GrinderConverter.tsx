import { useState } from 'react'
import type { CSSProperties } from 'react'
import { CATALOG, findGrinder, searchGrinders } from './grinders/catalog'
import { convertGrindSetting, getGrinderScale, parseDialValue } from './grinders/presets'
import { SIZE_LABEL } from './grinders/size'

export function GrinderConverter({
  defaultFrom = 'comandante-c40',
  defaultTo,
  targetRedClix = false,
  onApply,
  onClose,
  transferTo,
}: {
  defaultFrom?: string
  defaultTo?: string
  targetRedClix?: boolean
  onApply?: (setting: string, grinderId: string) => void
  onClose?: () => void
  /** «Моя кофемолка»: the target is fixed and styled by the host screen. */
  transferTo?: string
}) {
  const [fromId, setFromId] = useState(defaultFrom)
  const [fromValue, setFromValue] = useState('')
  const [fromRedClix, setFromRedClix] = useState(false)

  const [toId, setToId] = useState(defaultTo ?? (defaultFrom === 'comandante-c40' ? 'timemore-c3' : 'comandante-c40'))
  const [toRedClix, setToRedClix] = useState(targetRedClix)

  const [searchFrom, setSearchFrom] = useState('')
  const [searchTo, setSearchTo] = useState('')
  const [showSearchFrom, setShowSearchFrom] = useState(false)
  const [showSearchTo, setShowSearchTo] = useState(false)

  const fromGrinder = findGrinder(fromId)
  const toGrinder = findGrinder(toId)
  const fromScale = getGrinderScale(fromId)
  const toScale = getGrinderScale(toId)

  const conversion = convertGrindSetting(fromId, fromValue, toId, fromRedClix, toRedClix)

  const transfer = transferTo !== undefined
  // The recipe editor keeps its own inline look; the grinder screen styles by class.
  const look = (style: CSSProperties) => (transfer ? undefined : style)
  // Outside the preset points the formula clamps to an end, which would read as a real answer.
  const source = parseDialValue(fromValue, fromScale)
  const factor = fromId === 'comandante-c40' && fromRedClix ? 2 : 1
  const outside = transfer && !!fromScale && source !== null
    && (source < fromScale.points[0] * factor || source > fromScale.points[6] * factor)
  const shown = outside ? undefined : conversion

  const filteredFrom = searchFrom.trim() ? searchGrinders(searchFrom, 6) : CATALOG.slice(0, 6)
  const filteredTo = searchTo.trim() ? searchGrinders(searchTo, 6) : CATALOG.slice(0, 6)

  return (
    <div className={transfer ? 'grinder-transfer' : 'card'} style={look({ display: 'block', cursor: 'default', background: '#1e1e24', border: '1px solid #3a3a44' })}>
      {transfer ? <p className="small">Ориентир по усреднённым шкалам, не измерение. В твои настройки ничего не записывается.</p> : <>
      <div style={look({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 })}>
        <div style={look({ fontWeight: 600, fontSize: 16 })}>🔄 Конвертер помола</div>
        {onClose && (
          <button className="x" onClick={onClose} aria-label="Закрыть конвертер">×</button>
        )}
      </div>
      <div className="small" style={look({ margin: '0 0 12px' })}>
        Ориентировочно переводит клики и деления между моделями по усреднённым шкалам. Это не замер:
        жернова, обжарка и износ сдвигают результат, поэтому ориентируйся на вкус и свою калибровку.
      </div>

      </>}

      {/* Кофемолка рецепта (ИСТОЧНИК) */}
      <div style={look({ background: '#242428', borderRadius: 12, padding: 10, marginBottom: 10 })}>
        <div className="small" style={look({ margin: '0 0 6px', color: '#4b8ef1' })}>{transfer ? 'Источник' : 'Откуда (из рецепта):'}</div>
        <div style={look({ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 })}>
          <button
            type="button"
            className="chip on"
            style={look({ flex: 1, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis' })}
            onClick={() => setShowSearchFrom(s => !s)}
          >
            {fromGrinder?.label ?? fromId} {showSearchFrom ? '▲' : '▼'}
          </button>
          <input
            style={look({ width: 100, minHeight: 44, color: '#17201d', background: '#fff', textAlign: 'center', fontWeight: 'bold' })}
            value={fromValue}
            onChange={e => setFromValue(e.target.value)}
            aria-label="Исходная настройка" placeholder="Значение"
          />
          <span style={look({ fontSize: 13, color: '#98989f' })}>{fromScale?.unit ?? (fromId === 'eureka-drogheria' ? 'дел.' : '')}</span>
        </div>

        {fromId === 'comandante-c40' && (
          <div style={look({ margin: '4px 0 6px' })}>
            <button
              type="button"
              className={'chip' + (fromRedClix ? ' on' : '')}
              style={look({ fontSize: 12, padding: '3px 8px' })}
              onClick={() => setFromRedClix(r => !r)}
            >
              {fromRedClix ? (transfer ? 'Red Clix у источника (×2)' : '🔴 Red Clix рецепта (×2)') : (transfer ? 'Обычная ось C40' : '⚪️ Обычная ось C40')}
            </button>
          </div>
        )}

        {showSearchFrom && (
          <div style={look({ marginTop: 8, paddingTop: 8, borderTop: '1px solid #333' })}>
            <input
              value={searchFrom}
              onChange={e => setSearchFrom(e.target.value)}
              placeholder="Поиск исходной кофемолки…"
              style={look({ marginBottom: 6, padding: '8px 10px' })}
            />
            <div className="lotChips" style={look({ flexWrap: 'wrap', maxHeight: 120, overflowY: 'auto' })}>
              {filteredFrom.map(g => (
                <button
                  key={g.id}
                  type="button"
                  className={'chip' + (fromId === g.id ? ' on' : '')}
                  style={look({ fontSize: 12, padding: '4px 8px' })}
                  onClick={() => { if (fromId !== g.id) { setFromValue(''); setFromRedClix(false) } setFromId(g.id); setShowSearchFrom(false); setSearchFrom('') }}
                >
                  {g.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Кофемолка пользователя (ЦЕЛЬ) */}
      <div style={look({ background: '#242428', borderRadius: 12, padding: 10, marginBottom: 12 })}>
        <div className="small" style={look({ margin: '0 0 6px', color: '#9ff59f' })}>{transfer ? 'Моя кофемолка' : 'Куда (твоя кофемолка):'}</div>
        {transfer ? <b className="grinder-target">{transferTo}</b> : <>
        <div style={look({ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 })}>
          <button
            type="button"
            className="chip on"
            style={look({ flex: 1, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis' })}
            onClick={() => setShowSearchTo(s => !s)}
          >
            {toGrinder?.label ?? toId} {showSearchTo ? '▲' : '▼'}
          </button>
          <button
            type="button"
            className="chip"
            style={look({ background: '#2c2c31', fontSize: 12, padding: '6px 10px' })}
            onClick={() => {
              // Swap grinders
              const tmpId = fromId
              const tmpVal = conversion ? String(conversion.targetValue) : ''
              setFromId(toId)
              setToId(tmpId)
              setFromValue(tmpVal)
              // режим Red Clix относится к кофемолке, а не к стороне — переносим вместе с ней
              setFromRedClix(toRedClix)
              setToRedClix(fromRedClix)
            }}
          >
            ⇅ поменять
          </button>
        </div>

        {toId === 'comandante-c40' && (
          <div style={look({ margin: '4px 0 6px' })}>
            <button
              type="button"
              className={'chip' + (toRedClix ? ' on' : '')}
              style={look({ fontSize: 12, padding: '3px 8px' })}
              onClick={() => setToRedClix(r => !r)}
            >
              {toRedClix ? '🔴 Мой Red Clix (×2)' : '⚪️ Моя C40 обычная'}
            </button>
          </div>
        )}

        {showSearchTo && (
          <div style={look({ marginTop: 8, paddingTop: 8, borderTop: '1px solid #333' })}>
            <input
              value={searchTo}
              onChange={e => setSearchTo(e.target.value)}
              placeholder="Поиск целевой кофемолки…"
              style={look({ marginBottom: 6, padding: '8px 10px' })}
            />
            <div className="lotChips" style={look({ flexWrap: 'wrap', maxHeight: 120, overflowY: 'auto' })}>
              {filteredTo.map(g => (
                <button
                  key={g.id}
                  type="button"
                  className={'chip' + (toId === g.id ? ' on' : '')}
                  style={look({ fontSize: 12, padding: '4px 8px' })}
                  onClick={() => { if (toId !== g.id) setToRedClix(false); setToId(g.id); setShowSearchTo(false); setSearchTo('') }}
                >
                  {g.label}
                </button>
              ))}
            </div>
          </div>
        )}
        </>}
      </div>

      {/* РЕЗУЛЬТАТ */}
      {shown ? (
        <div style={look({ textAlign: 'center', background: '#0a3d91', borderRadius: 12, padding: '14px 10px', marginTop: 8 })}>
          <div className="small" style={look({ color: '#cfd6e4', margin: '0 0 4px' })}>
            {fromGrinder?.label} ({fromValue} {fromScale?.unit}){!transfer && ' ≈'}
          </div>
          <div style={look({ fontSize: 32, fontWeight: 700, color: '#fff', fontVariantNumeric: 'tabular-nums' })}>
            {transfer && '≈ '}{shown.targetSetting}
          </div>
          <div style={look({ fontSize: 14, color: '#e0e7ff', marginTop: 4 })}>
            {transfer ? `ориентир, не измерение · уровень «${SIZE_LABEL[shown.size]}»` : <>на {toGrinder?.label} · уровень {SIZE_LABEL[shown.size]}</>}
          </div>
          {!transfer && toScale?.dialRange && (
            <div className="small" style={look({ color: '#a5b4fc', margin: '4px 0 0' })}>
              Шкала модели: {toScale.dialRange}
              {toScale.burrs ? ` (${toScale.burrs === 'flat' ? 'плоские' : 'конические'} жернова)` : ''}
            </div>
          )}

          {onApply && (
            <button
              type="button"
              className="btn"
              style={look({ marginTop: 10, background: '#fff', color: '#0a3d91' })}
              onClick={() => onApply(`≈ ${shown.targetSetting}`, toId)}
            >
              Использовать в рецепте
            </button>
          )}
        </div>
      ) : (
        <div className="small" style={look({ textAlign: 'center', color: '#f7e6cb' })}>
          {transfer && <b className="grinder-nodata">нет данных</b>}
          {outside ? 'Это значение вне шкалы, для которой есть ориентиры.'
            : fromId === 'eureka-drogheria' || toId === 'eureka-drogheria'
            ? 'Для Drogheria нет проверенного перевода. Запиши деления своей шкалы вручную.'
            : !fromScale || !toScale ? 'Для этой модели нет проверенного перевода.'
            : fromValue.trim() ? 'Проверь формат исходной настройки.' : 'Введи настройку исходной кофемолки.'}
        </div>
      )}
    </div>
  )
}
