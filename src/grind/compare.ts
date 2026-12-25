import { sameGrindWitness, type GrindCheck } from './store'
import type { QualityFlag } from './analyze'
import { FLAG_TEXT } from './analyze'

/* Представление замера для истории и сравнения. Все размеры — оценки:
   фото даёт оптическую оценку, сито хранит номинальный ориентир фракции,
   а сырой D50 камеры — то, что камера увидела до поправки. */

export type GrindMethod = 'photo' | 'sieve' | 'unknown'

export interface GrindCheckView {
  id: string; at: number
  method: GrindMethod
  methodLabel: string
  measured: string
  setting?: number; grinderId?: string
  size: GrindCheck['size']; n: number
  flags?: QualityFlag[]        // undefined = не записано (старая запись), [] = записано «флагов нет»
  missing: string[]
  warnings: string[]
}

export interface GrindComparison {
  a: GrindCheckView; b: GrindCheckView
  comparable: boolean
  incomparableReason?: string
  settingChange?: { from: number; to: number; delta: number }
  d50Change?: { from: number; to: number; delta: number; basis: 'photo' | 'raw-sieve' }
  notes: string[]
  missing: string[]
}

const METHOD_LABEL: Record<GrindMethod, string> = {
  photo: 'по фото · оптическая оценка',
  sieve: 'по ситам · номинальный ориентир',
  unknown: 'старая запись · способ не указан',
}

const OBSERVATION_NOTE = 'Разница двух замеров — наблюдение, а не доказанная причина: влияют способ замера, качество снимка и другие факторы.'

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const positive = (v: unknown): v is number => finite(v) && v > 0

const methodOf = (c: GrindCheck): GrindMethod =>
  c.source === 'photo' ? 'photo' : c.source === 'sieve' ? 'sieve' : 'unknown'

function measuredText(c: GrindCheck): string {
  if (c.source === 'photo') return `D50 по фото ≈ ${Math.round(c.d50)} мкм (оценка, не измерение)`
  if (c.source === 'sieve') {
    const nominal = `номинал фракции ${Math.round(c.d50)} мкм (не измерение)`
    return positive(c.rawD50)
      ? `Сырой D50 камеры ≈ ${Math.round(c.rawD50)} мкм; ${nominal}`
      : `Сырой D50 камеры не записан; ${nominal}`
  }
  return `D50 ≈ ${Math.round(c.d50)} мкм (способ не указан, оценка)`
}

function missingOf(c: GrindCheck): string[] {
  const out: string[] = []
  if (!finite(c.setting)) out.push('Настройка кофемолки не записана.')
  if (!c.grinderId) out.push('Кофемолка не указана.')
  if (c.source !== 'photo' && c.source !== 'sieve') out.push('Способ замера не указан (старая запись).')
  if (c.flags === undefined) out.push('Качество снимка не записано (старая запись).')
  if (!finite(c.calibrationFactor)) out.push('Поправка калибровки не записана.')
  if (!c.taste) out.push('Вкус не отмечен (необязательно).')
  return out
}

export function checkView(c: GrindCheck): GrindCheckView {
  const method = methodOf(c)
  const flags = c.flags
  return {
    id: c.id, at: c.at, method, methodLabel: METHOD_LABEL[method],
    measured: measuredText(c),
    ...(finite(c.setting) ? { setting: c.setting } : {}),
    ...(c.grinderId ? { grinderId: c.grinderId } : {}),
    size: c.size, n: c.n,
    ...(flags ? { flags: [...flags] } : {}),
    missing: missingOf(c),
    warnings: (flags ?? [])
      .filter((f): f is QualityFlag => Object.hasOwn(FLAG_TEXT, f))
      .map(f => FLAG_TEXT[f]),
  }
}

export function compareChecks(a: GrindCheck, b: GrindCheck): GrindComparison {
  const va = checkView(a)
  const vb = checkView(b)
  const notes: string[] = [OBSERVATION_NOTE]

  const setA = a.setting, setB = b.setting
  let settingChange: GrindComparison['settingChange']
  if (a.grinderId && a.grinderId === b.grinderId && finite(setA) && finite(setB) &&
      (!a.grinderProfile || !b.grinderProfile || sameGrindWitness(a.grinderProfile, b.grinderProfile))) {
    if (!sameGrindWitness(a.grinderProfile, b.grinderProfile)) notes.push('Физический профиль не подтверждён: разница записанных настроек только справочная.')
    const delta = setB - setA
    settingChange = { from: setA, to: setB, delta }
    if (delta === 0) notes.push('Настройка не менялась: это повтор на одной настройке, а не проверка смены.')
  } else if (a.grinderId && b.grinderId && (a.grinderId !== b.grinderId ||
      (a.grinderProfile && b.grinderProfile && !sameGrindWitness(a.grinderProfile, b.grinderProfile)))) {
    notes.push('Разные кофемолки: настройки шкал напрямую не сравниваются.')
  } else if (!a.grinderId && !b.grinderId && finite(setA) && finite(setB)) {
    notes.push('Кофемолка не указана: настройки шкал напрямую не сравниваются.')
  }

  const bracketA = a.sieveBracket, bracketB = b.sieveBracket
  const rawA = a.rawD50, rawB = b.rawD50
  let comparable = false
  let incomparableReason: string | undefined
  let d50Change: GrindComparison['d50Change']
  if (va.method === 'photo' && vb.method === 'photo') {
    /* Оценка D50 уже умножена на поправку: при разных или неизвестных поправках
       дельта смешала бы помол и калибровку, поэтому показываем оценки отдельно. */
    const ca = a.calibrationFactor, cb = b.calibrationFactor
    if (finite(ca) && finite(cb) && Math.abs(ca - cb) <= 0.005) {
      comparable = true
      d50Change = { from: a.d50, to: b.d50, delta: b.d50 - a.d50, basis: 'photo' }
    } else {
      const fa = finite(ca) ? `×${ca.toFixed(2)}` : 'не записана'
      const fb = finite(cb) ? `×${cb.toFixed(2)}` : 'не записана'
      incomparableReason = `${finite(ca) && finite(cb) ? 'Поправки калибровки различаются' : 'Поправка калибровки не записана хотя бы у одного замера'} (A ${fa}, B ${fb}): дельта D50 не сравнивается.`
      notes.push(`Оценки D50 по отдельности: A ≈ ${Math.round(a.d50)} мкм (${fa}), B ≈ ${Math.round(b.d50)} мкм (${fb}).`)
    }
  } else if (va.method === 'sieve' && vb.method === 'sieve') {
    if (bracketA && bracketB && bracketA === bracketB && positive(rawA) && positive(rawB)) {
      comparable = true
      d50Change = { from: rawA, to: rawB, delta: rawB - rawA, basis: 'raw-sieve' }
    } else if (!bracketA || !bracketB) {
      incomparableReason = 'Фракция сита не записана хотя бы у одного замера: сравнить нечем.'
    } else if (bracketA !== bracketB) {
      incomparableReason = 'Разные ситовые фракции: номинальные ориентиры не сравниваются как измерение.'
    } else {
      incomparableReason = 'Нет сырой оптической оценки камеры хотя бы у одного замера: сравнить нечем.'
    }
  } else if (va.method === 'unknown' || vb.method === 'unknown') {
    incomparableReason = 'Способ замера не указан (старая запись): размеры не сравниваются.'
  } else {
    incomparableReason = 'Способы разные (фото и ситы): размеры не сравниваются напрямую без подтверждённой калибровки.'
  }

  if (a.size !== b.size) notes.push('Замеры целились в разные уровни крупности: это не повтор одного эксперимента.')

  return {
    a: va, b: vb, comparable,
    ...(incomparableReason ? { incomparableReason } : {}),
    ...(settingChange ? { settingChange } : {}),
    ...(d50Change ? { d50Change } : {}),
    notes,
    missing: [...new Set([...va.missing, ...vb.missing])],
  }
}
