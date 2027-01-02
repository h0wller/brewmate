import { useRef, useState, useSyncExternalStore } from 'react'
import { EXTRACTION_HISTORY_CHANGED } from '../extraction/history'
import type { BrewLog, Recipe } from '../types'
import type { BeanRecipeSelection } from './types'
import { isValidBeanRecipeSelection } from './selection'
import { isWaterTdsBand, waterTdsBandFromKey, WATER_TDS_BAND_LABEL } from '../water/tds'
import { waterAdvice } from './scenarios/waterSettings'
import { readExtractionHistory } from '../extraction/history'
import { calculateCupExtraction, readExtractionMeasurement, readMassObservation } from '../extraction/measurement'
import { hasUserReportedBrewLogField } from '../brewlog/provenance'
import { loadSkillLevel, showHints, SKILL_LEVEL_CHANGED } from './level'
import './enso.css'
import { useLivingEnsoHelpTarget } from './LivingEnsoCue'

export type EnsoHint = { message: string; detail?: string }

function waterHint(band: unknown, prefix: string): EnsoHint | null {
  if (!isWaterTdsBand(band)) return null
  return {
    message: prefix + WATER_TDS_BAND_LABEL[band] + ' — категория воды, не измерение напитка.',
    detail: waterAdvice(band === 'low' ? 'soft' : band === 'high' ? 'hard' : 'balanced'),
  }
}

export function beanHint(selection: BeanRecipeSelection): EnsoHint | null {
  if (!isValidBeanRecipeSelection(selection)) return { message: 'Для расчёта плана нужны метод и доза от 1 до 500 г.' }
  return waterHint(selection.water ? waterTdsBandFromKey(selection.water) : null, 'Выбранная категория: ')
}

export function seedHint(plan: Recipe): EnsoHint {
  const water = waterHint(plan.waterTdsBand, 'Исходный несохранённый план: ')
  return water ?? {message:'Исходный несохранённый план — отправная точка, а не результат измеренной чашки.'}
}

export function cupHint(log: BrewLog, measurementSurface = false): EnsoHint | null {
  const { records, warning, unanchored } = readExtractionHistory(log)
  if (warning) return {message:'Не удалось подтвердить сохранённые замеры напитка.'}
  const known = records.flatMap(record => {
    const measurement = readExtractionMeasurement(record.measurement)
    return measurement ? [measurement] : []
  })
  if (!known.length) {
    if (records.some(record => readMassObservation(record.measurement))) return measurementSurface ? null : {message:'Фактическая доза сохранена со слов пользователя. TDS не записан, EY не рассчитан.'}
    if (records.length || unanchored) return {message:'Нет замеров напитка с подтверждённой привязкой и поддерживаемым форматом.'}
    const water = waterHint(log.waterTdsBand, 'Сохранённая категория: ')
    if (measurementSurface) return water
    return water ?? {message:'Замеры TDS напитка не сохранены. Без замера не рассчитывается EY.', detail:'Для расчёта EY также нужны фактическая сухая доза и масса всего напитка.'}
  }
  // This is a cup-level hint, not a selected reading. Imported/stored array
  // order is not chronology, and a TDS-only record does not erase another EY.
  if (!known.some(measurement => calculateCupExtraction(measurement) !== null)) return measurementSurface ? null : {
    message:'TDS сохранён, рассчитанного EY пока нет. Если нужен EY, укажи фактическую сухую дозу и массу всего напитка вместо плановых значений.',
  }
  if (!hasUserReportedBrewLogField(log, 'taste')) return {
    message:'Нет подтверждённой оценки вкуса. TDS/EY сами по себе не определяют вкус.',
  }
  return null
}

function subscribe(refresh: () => void) {
  window.addEventListener('storage', refresh)
  window.addEventListener(SKILL_LEVEL_CHANGED, refresh)
  window.addEventListener(EXTRACTION_HISTORY_CHANGED, refresh)
  return () => {
    window.removeEventListener('storage', refresh)
    window.removeEventListener(SKILL_LEVEL_CHANGED, refresh)
    window.removeEventListener(EXTRACTION_HISTORY_CHANGED, refresh)
  }
}

/** Local, route-specific observation only; no chat, requests or persistent writes. */
export function EnsoGuidance({ readHint }: { readHint: () => EnsoHint | null }) {
  const snapshot = useSyncExternalStore(subscribe, () => {
    if (!showHints(loadSkillLevel())) return ''
    const hint = readHint()
    return hint ? JSON.stringify(hint) : ''
  }, () => '')
  const [dismissed, setDismissed] = useState('')
  const help = useRef<HTMLElement>(null)
  useLivingEnsoHelpTarget(help, !!snapshot && snapshot !== dismissed)
  if (!snapshot || snapshot === dismissed) return null
  const hint = JSON.parse(snapshot) as EnsoHint
  return <aside ref={help} className="enso-guidance" aria-label="Подсказка Enso">
    <div className="enso-heading"><strong>Enso</strong><button type="button" aria-label="Скрыть подсказку Enso" onClick={() => setDismissed(snapshot)}>Скрыть</button></div>
    <p>{hint.message}</p>
    {hint.detail && <details><summary>Почему</summary><p className="small">{hint.detail}</p></details>}
  </aside>
}
