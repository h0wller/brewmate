import type { BeanProfile, BrewStep, Grind, Recipe } from '../types'
import { uid } from '../storage'
import { GRIND_SIZES, describeCoarseness } from '../grinders/size'
import type { GrindSize } from '../grinders/size'
import { BREW_KNOWLEDGE } from './knowledge'
import { beanProcessLabel } from './processLabel'
import type { WaterTdsBand } from '../water/tds'

export type RoastLevel = 'light' | 'medium' | 'dark'
export type MethodKey = 'v60' | 'hario-switch' | 'drip' | 'moccamaster' | 'french' | 'aero' | 'cupping'
// Legacy identifiers are kept for compatibility; they represent TDS buckets, not water hardness.
export type MoccamasterMode = 'standard' | 'manual-prewet'
export type WaterKey = 'balanced' | 'soft' | 'hard'

export const LEVEL_LABEL: Record<RoastLevel, string> = {
  light: 'светлая', medium: 'средняя', dark: 'тёмная',
}

export const WATER_PROFILES: Record<WaterKey, { label: string; sub: string }> = {
  soft: {
    label: '💧 Низкий TDS',
    sub: 'Относительная отметка по твоему TDS-метру. Сравнивай показания одним и тем же прибором: коэффициенты пересчёта у приборов различаются.',
  },
  balanced: {
    label: '⚖️ Средний TDS',
    sub: 'Категория для контекста заваривания, а не оценка сбалансированности воды. TDS сам по себе не показывает её минеральный состав.',
  },
  hard: {
    label: '🪨 Высокий TDS',
    sub: 'Относительная отметка по твоему TDS-метру. TDS не определяет жёсткость (GH) или щёлочность (KH); для них нужны отдельные измерения.',
  },
}

/* Базовые настройки под среднюю обжарку. Помол — уровень общей шкалы крупности,
   а не клики конкретной кофемолки: в настройку своей кофемолки он переводится
   через калибровку пользователя (grinders/profile.ts). */
export const METHODS: Record<MethodKey, { label: string; ratio: number; size: GrindSize; temp: number; bloom: number }> = {
  v60: { label: 'V60', ratio: 16, size: 'medium_fine', temp: 93, bloom: 45 },
  'hario-switch': { label: 'Hario Switch', ratio: 16.7, size: 'medium', temp: 93, bloom: 0 },
  drip: { label: 'Капельная', ratio: 15, size: 'medium', temp: 93, bloom: 30 },
  moccamaster: { label: 'Moccamaster', ratio: 16.7, size: 'medium_coarse', temp: 94, bloom: 35 },
  french: { label: 'Френч-пресс', ratio: 15, size: 'coarse', temp: 95, bloom: 0 },
  aero: { label: 'Аэропресс', ratio: 13, size: 'medium_fine', temp: 90, bloom: 0 },
  cupping: { label: 'Каппинг', ratio: 18, size: 'medium_coarse', temp: 94, bloom: 0 },
}

export const levelFromAgtron = (a: number): RoastLevel =>
  a >= 70 ? 'light' : a >= 55 ? 'medium' : 'dark'

export function localDay(now: Date): string {
  return [String(now.getFullYear()).padStart(4, '0'), String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')].join('-')
}

export function recordedRoastDate(value: BeanProfile['roastDate'], today: string): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000') || value > today) return null
  const parsed = new Date(value + 'T00:00:00Z')
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null
}

export const daysSince = (iso?: string): number | null => {
  const today = localDay(new Date())
  const roast = recordedRoastDate(iso, today)
  // Count local calendar dates, independent of the hour or DST changes.
  return roast ? (Date.parse(today) - Date.parse(roast)) / 86400000 : null
}

/* Фото зерна → средний цвет → прикидка Agtron.
   Снимать на белом фоне при дневном свете. */
export function analyzeBeanPhoto(file: File): Promise<{ agtron: number; level: RoastLevel; color: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      const size = 120
      const canvas = document.createElement('canvas')
      canvas.width = size; canvas.height = size
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(img, 0, 0, size, size)
      const { data } = ctx.getImageData(0, 0, size, size)
      let r = 0, g = 0, b = 0, n = 0
      for (let i = 0; i < data.length; i += 4) {
        const R = data[i], G = data[i + 1], B = data[i + 2]
        const lum = 0.2126 * R + 0.7152 * G + 0.0722 * B
        if (lum > 235) continue // белый фон
        if (lum < 15) continue  // тени
        r += R; g += G; b += B; n++
      }
      URL.revokeObjectURL(url)
      if (!n) { reject(new Error('Не вижу зерно в кадре — попробуй на белом фоне')); return }
      r /= n; g /= n; b /= n
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
      const agtron = Math.max(20, Math.min(95, Math.round((lum - 20) * 0.75 + 30)))
      resolve({ agtron, level: levelFromAgtron(agtron), color: `rgb(${r | 0},${g | 0},${b | 0})` })
    }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Не удалось открыть фото')) }
    img.src = url
  })
}

export interface Recommendation {
  coarseness: number          // дробная крупность: 0 — очень мелкий … 6 — очень крупный
  size: GrindSize             // ближайший уровень шкалы
  nudge: -1 | 0 | 1           // −1 «чуть мельче», +1 «чуть крупнее» относительно уровня
  temp: number; ratio: number; bloom: number; tips: string[]
  moccamasterMode?: MoccamasterMode
}

export function recommend(
  bean: BeanProfile,
  method: MethodKey,
  water: WaterKey = 'balanced',
  dose = 15,
  moccamasterMode: MoccamasterMode = 'manual-prewet',
): Recommendation {
  const m = METHODS[method]
  let coarse = GRIND_SIZES.indexOf(m.size)   // в долях уровня шкалы
  let temp = m.temp
  let ratio = m.ratio
  let bloom = m.bloom
  const tips: string[] = []

  if (bean.roastLevel === 'dark') {
    coarse += 0.4
    if (method === 'moccamaster') tips.push('Тёмная обжарка — пробный ориентир помола немного крупнее.')
    else { temp -= 3; tips.push('Тёмная обжарка — помол крупнее и вода холоднее, чтобы не горчить.') }
  }
  if (bean.roastLevel === 'light') {
    coarse -= 0.4
    if (method === 'moccamaster') tips.push('Светлая обжарка — пробный ориентир помола немного мельче.')
    else { temp += 2; tips.push('Светлая обжарка — мельче помол и горячее вода для плотной экстракции.') }
  }

  const days = daysSince(bean.roastDate)
  if (days !== null) {
    // Only these generated plans consume the recommended bloom duration.
    // Moccamaster uses its separate, fixed manual prewet step in the selected plan.
    if (days < 7 && (method === 'v60' || method === 'drip')) {
      bloom += 15
      tips.push(`Свежее зерно (${days} дн.) — дегазация: блюм дольше на 15 сек.`)
    } else if (days > 30) {
      tips.push(`Зерну ${days} дн. — оценивай вкус и проток; один только возраст не задаёт обязательную поправку помола.`)
    }
  }

  if (bean.process && ['honey', 'natural', 'anaerobic', 'natural-anaerobic', 'washed-anaerobic', 'honey-anaerobic'].includes(bean.process)) {
    tips.push(`Обработка «${(bean.process === 'honey' ? 'Honey' : beanProcessLabel(bean.process))}»: не меняй помол или температуру автоматически только по названию процесса; начни с профиля устройства и корректируй по вкусу/протоку.`)
  }

  if (water !== 'balanced') {
    tips.push('Выбран диапазон TDS. Сам по себе TDS не показывает жёсткость (GH: кальций и магний), щёлочность или ионный состав воды, поэтому рецепт автоматически не меняется. Для оценки состава нужны отдельные измерения GH и щёлочности; KH-тест — только бытовой ориентир.')
  }

  if (dose >= 40) {
    coarse += 0.35
    tips.push(`Большая порция (${dose} г) — слой кофе толще: помол чуть крупнее для равномерного пролива.`)
  }

  if (method === 'moccamaster') {
    const k = BREW_KNOWLEDGE.moccamaster
    tips.push(`Стартовые диапазоны BrewMate: ${k.grindDescription}; ${k.ratioMin}–${k.ratioMax} г воды на 1 г кофе, ${k.targetTempMinC}–${k.targetTempMaxC} °C.`)
    tips.push('Moccamaster USA Support: качественный ориентир только по помолу, не калибровка шкалы и не источник всех численных диапазонов.')
    if (moccamasterMode === 'standard') {
      bloom = 0
      tips.push('Штатный цикл без ручного предсмачивания. Всю воду по рецепту налей в резервуар.')
    } else {
      tips.push('Этот рецепт включает ручное предсмачивание. Вода предсмачивания входит в общий объём. Штатный цикл без ручного предсмачивания — отдельный план.')
    }
    /* Не уводим Moccamaster в условный эспрессо/мока-диапазон из-за общих поправок.
       Для светлой обжарки допускаем небольшой шаг мельче внутри фильтр-диапазона. */
    coarse = Math.max(3.6, coarse)
    ratio = Math.max(k.ratioMin, Math.min(k.ratioMax, ratio))
    // 94 °C is a compatible plan reference, not a setpoint of the automatic heater.
    temp = m.temp
  }

  const { size, nudge } = describeCoarseness(coarse)
  return {
    coarseness: Math.max(0, Math.min(GRIND_SIZES.length - 1, coarse)),
    size,
    nudge,
    temp: Math.max(85, Math.min(98, temp)),
    ratio,
    bloom,
    tips,
    ...(method === 'moccamaster' ? { moccamasterMode } : {}),
  }
}

export function recipeFromBean(
  bean: BeanProfile,
  method: MethodKey,
  rec: Recommendation,
  grind: Grind,
  dose = 15,
  waterTdsBand?: WaterTdsBand,
): Recipe {
  const water = Math.round(dose * rec.ratio)
  const steps = methodSteps(method, dose, water, rec)
  return {
    id: uid(),
    title: `${bean.name || 'Зерно'} · ${METHODS[method].label}`,
    method,
    beanId: bean.id,
    beanRoastDate: bean.roastDate,
    ...(waterTdsBand ? { waterTdsBand } : {}),
    doseG: dose,
    waterG: water,
    tempC: rec.temp,
    grind,
    steps,
    createdAt: Date.now(),
  }
}

// Keep these human instructions useful in older consumers which do not read valve.
export const SWITCH_STARTER_NOTES = {
  closed: 'Закрой клапан. Залей всю воду и дай кофе настояться.',
  open: 'Открой клапан. Дождись, пока кофе стечёт. Время слива ориентировочное.',
} as const

export function methodSteps(method: MethodKey, dose: number, water: number,
  rec: Pick<Recommendation, 'bloom' | 'moccamasterMode'>): BrewStep[] {
  let steps: BrewStep[]
  if (method === 'french') steps = [
    { duration: 60, pourTo: water, note: 'Залей всю воду' },
    { duration: 240, pourTo: water, note: 'Дай кофе настояться. В конце сними корку.' },
    { duration: 30, pourTo: water, note: 'Медленно опусти поршень' },
  ]
  else if (method === 'hario-switch') steps = [
    { duration: 120, pourTo: water, valve: 'closed', note: SWITCH_STARTER_NOTES.closed },
    { duration: 60, pourTo: water, valve: 'open', note: SWITCH_STARTER_NOTES.open },
  ]
  else if (method === 'cupping') steps = [
    { duration: 240, pourTo: water, note: 'залить и настоять 4 мин' },
    { duration: 60, pourTo: water, note: 'сломать корку, снять пену' },
  ]
  else if (method === 'moccamaster') {
    /* В данном плане ручное предсмачивание включено перед автоматическим циклом.
       В резервуар наливается остаток, чтобы предсмачивание не увеличило общую пропорцию. */
    const prewet = Math.min(Math.round(dose * 2.5), water)
    const rinse = { duration: 30, pourTo: 0, note: 'Промой бумажный фильтр горячей водой, прогрей корзину и слей воду. Засыпь кофе и выровняй слой.' }
    const cycle = { duration: 240, pourTo: water, note: 'Запусти Moccamaster и дождись завершения автоматического цикла и стекания.' }
    steps = rec.moccamasterMode === 'standard' ? [
      rinse,
      { duration: 30, pourTo: water, note: 'Налей всю воду в резервуар Moccamaster.' },
      cycle,
    ] : [
      rinse,
      { duration: 35, pourTo: prewet, note: 'Предсмачивание в этом плане: равномерно увлажни весь кофе до указанного целевого веса. Подожди 30–40 сек для дегазации.' },
      { duration: 30, pourTo: water, note: 'Налей оставшуюся воду в резервуар Moccamaster.' },
      cycle,
    ]
  }
  else if (method === 'aero') steps = [
    { duration: 30, pourTo: water, note: 'залить и перемешать' },
    { duration: 90, pourTo: water, note: 'продавить' },
  ]
  else steps = [
    { duration: rec.bloom, pourTo: Math.round(dose * 3), note: 'блюм' },
    { duration: 30, pourTo: Math.round(water * 0.6), note: 'первое вливание' },
    { duration: 30, pourTo: water, note: 'второе вливание' },
  ]
  return steps
}
