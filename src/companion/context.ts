import type {
  BeanProfile,
  BrewLog,
  BrewLogProvenanceFieldV1,
  BrewLogFieldSourceV1,
  Recipe,
  WeightSample,
  WeightSampleInstrumentEvidenceV1,
} from '../types'
import type { Route } from '../route'
import { formatGrind } from '../grinders/grind'
import { METHODS, WATER_PROFILES } from '../beans/engine'
import type { BeanRecipeSelection } from './types'
import { isWaterTdsBand, WATER_TDS_BAND_LABEL } from '../water/tds'
import { actualCupWater } from '../brewlog/actualWater'
import { hasUserReportedBrewLogField } from '../brewlog/provenance'
import { describeWater, waterSnapshot } from '../water/profiles'

const MAX_CONTEXT_CHARS = 4_000
const MAX_BREWLOG_TITLE_CHARS = 120
const tasteLabels: Record<string, string> = {
  sour: 'кислый',
  bitter: 'горький',
  weak: 'водянистый',
  balanced: 'сбалансированный',
}

function boundedContext(parts: string[]): string {
  const text = parts.filter(Boolean).join('\n')
  return text.length <= MAX_CONTEXT_CHARS
    ? text
    : text.slice(0, MAX_CONTEXT_CHARS - 24) + '\n[контекст сокращён]'
}

function waterContext(band: unknown, source?: string): string {
  if (band === undefined) return 'Категория TDS не сохранена в этом рецепте или записи журнала.'
  if (!isWaterTdsBand(band)) return 'Категория TDS не распознана и не учитывается в контексте.'
  const label = WATER_TDS_BAND_LABEL[band]
  const attribution = source === undefined
    ? 'Выбранная категория TDS: ' + label + ' (пользовательская отметка'
    : 'Сохранённая категория TDS: ' + label + ' (' + source
  return attribution +
    '; не измерение; не определяет GH/жёсткость или KH/щёлочность).'
}

function fieldSource(
  log: BrewLog,
  field: BrewLogProvenanceFieldV1,
): BrewLogFieldSourceV1 | undefined {
  return log.provenance?.version === 1 ? log.provenance.fields?.[field] : undefined
}

function hasOpaqueVersion(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return Object.prototype.hasOwnProperty.call(record, 'version') && record.version !== 1
}

function sourceLabel(log: BrewLog, field: BrewLogProvenanceFieldV1): string {
  if (hasOpaqueVersion((log as unknown as { provenance?: unknown }).provenance)) {
    return 'provenance неизвестной версии не интерпретируется этой версией BrewMate'
  }
  const source = fieldSource(log, field)
  if (!source) return 'источник не указан'

  switch (source.kind) {
    case 'recipe_snapshot': return 'снимок рецепта'
    case 'timer': return 'таймер приложения'
    case 'derived': return 'расчётная величина'
    case 'calculated': return 'расчёт из сохранённых данных'
    case 'estimated': return 'оценка по методу ' + source.method + ' (версия ' + source.version + ')'
    case 'user_selected': return 'выбрано пользователем'
    case 'user_reported': return 'сообщено пользователем'
    case 'user_edited': return 'изменено пользователем'
    default: return 'источник не указан'
  }
}

function isValidWeightSample(sample: unknown): sample is WeightSample {
  if (typeof sample !== 'object' || sample === null || Array.isArray(sample)) return false
  const value = sample as Record<string, unknown>
  return typeof value.t === 'number' && Number.isFinite(value.t) && value.t >= 0 &&
    typeof value.g === 'number' && Number.isFinite(value.g)
}

function hasUnsupportedFutureEvidence(sample: unknown): boolean {
  if (!isValidWeightSample(sample)) return false
  return hasOpaqueVersion((sample as unknown as Record<string, unknown>).evidence)
}

function isInstrumentEvidence(
  sample: unknown,
): sample is WeightSample & { evidence: WeightSampleInstrumentEvidenceV1 } {
  if (!isValidWeightSample(sample)) return false
  const evidence = (sample as { evidence?: unknown }).evidence
  if (typeof evidence !== 'object' || evidence === null || Array.isArray(evidence)) return false
  const value = evidence as Record<string, unknown>
  if (value.version !== 1 || value.kind !== 'instrument_reading') return false
  if (typeof value.instrument !== 'object' || value.instrument === null || Array.isArray(value.instrument)) return false

  const instrument = value.instrument as Record<string, unknown>
  if (instrument.type !== 'scale' || instrument.transport !== 'web_bluetooth') return false
  if (typeof instrument.driverId !== 'string' || instrument.driverId.trim().length === 0) return false
  if (instrument.driverLabel !== undefined &&
    (typeof instrument.driverLabel !== 'string' || instrument.driverLabel.trim().length === 0)) return false

  const deviceValueG = value.deviceValueG
  const siteTareOffsetG = value.siteTareOffsetG
  const receivedAtMs = value.receivedAtMs
  return value.sourceUnit === 'г' &&
    typeof deviceValueG === 'number' && Number.isFinite(deviceValueG) &&
    typeof siteTareOffsetG === 'number' && Number.isFinite(siteTareOffsetG) &&
    typeof sample.g === 'number' && Number.isFinite(sample.g) &&
    sample.g === Math.round((deviceValueG - siteTareOffsetG) * 10) / 10 &&
    typeof value.deviceStable === 'boolean' &&
    typeof receivedAtMs === 'number' && Number.isFinite(receivedAtMs) && receivedAtMs >= 0
}

function describeBrewLog(log: BrewLog): string[] {
  const parts: string[] = []
  const grind = formatGrind(log.grind)
  const planFields: { field: BrewLogProvenanceFieldV1; text: string }[] = [
    ...(log.method ? [{ field: 'method' as const, text: 'метод ' + log.method }] : []),
    ...(Number.isFinite(log.doseG) ? [{ field: 'doseG' as const, text: log.doseG + ' г кофе' }] : []),
    ...(Number.isFinite(log.waterG) ? [{ field: 'waterG' as const, text: log.waterG + ' г воды' }] : []),
    ...(Number.isFinite(log.tempC) ? [{ field: 'tempC' as const, text: 'температура ' + log.tempC + ' °C' }] : []),
    ...(grind ? [{ field: 'grind' as const, text: 'помол ' + grind }] : []),
    ...(Array.isArray(log.steps) ? [{ field: 'steps' as const, text: 'сохранено шагов: ' + log.steps.length }] : []),
  ]
  const missingParameters = [
    ...(!log.method ? ['метод не указан'] : []),
    ...(!Number.isFinite(log.doseG) ? ['доза не указана'] : []),
    ...(!Number.isFinite(log.waterG) ? ['количество воды не указано'] : []),
    ...(!Number.isFinite(log.tempC) ? ['температура не указана'] : []),
    ...(!grind ? ['помол не указан'] : []),
    ...(!Array.isArray(log.steps) ? ['шаги рецепта не сохранены'] : []),
  ]
  if (log.grind?.grinder?.label) planFields.push({
    field: 'grind',
    text: 'кофемолка ' + log.grind.grinder.label,
  })
  const allRecipeSnapshot = planFields.length > 0 &&
    missingParameters.length === 0 &&
    planFields.every(item => fieldSource(log, item.field)?.kind === 'recipe_snapshot')
  const parameters = [
    ...planFields.map(item => item.text + ' [' + sourceLabel(log, item.field) + ']'),
    ...missingParameters,
  ]
  parts.push(
    (allRecipeSnapshot ? 'Поля из снимка рецепта: ' : 'Параметры BrewLog: ') +
    (parameters.length ? parameters.join('; ') + '.' : 'параметры не сохранены.'),
  )

  if (Number.isFinite(log.durationS)) {
    const source = fieldSource(log, 'durationS')
    if (source?.kind === 'timer' && source.clock === 'app_wall_clock') {
      parts.push('Длительность по таймеру BrewMate: ' + log.durationS + ' с.')
    } else {
      parts.push('В записи сохранена длительность ' + log.durationS + ' с (источник: ' + sourceLabel(log, 'durationS') + ').')
    }
  } else {
    parts.push('длительность таймера не сохранена.')
  }

  if (log.beanName) {
    parts.push('Зерно в записи: ' + log.beanName +
      (log.beanRoastDate ? ', дата обжарки ' + log.beanRoastDate + ' [' + sourceLabel(log, 'beanRoastDate') + ']' : '') +
      ' [' + sourceLabel(log, 'beanName') + '].')
  } else if (log.beanId) {
    parts.push('В записи указан beanId ' + log.beanId + ' [' + sourceLabel(log, 'beanId') + '].')
  }

  const curve = Array.isArray(log.curve) ? log.curve : []
  const last = curve.at(-1)
  if (curve.length) {
    const validSampleCount = curve.filter(isValidWeightSample).length
    const evidencedCount = curve.filter(isInstrumentEvidence).length
    const unsupportedEvidenceCount = curve.filter(hasUnsupportedFutureEvidence).length
    const malformedCount = curve.length - validSampleCount
    parts.push(
      'Сохранённая весовая кривая: записано точек ' + curve.length +
      '; корректных точек: ' + validSampleCount +
      '; точки с валидным BLE evidence: ' + evidencedCount +
      '; точки с неподдерживаемым evidence: ' + unsupportedEvidenceCount +
      '; без evidence: ' + (validSampleCount - evidencedCount - unsupportedEvidenceCount) +
      '; повреждено ' + malformedCount + '.',
    )

    if (isInstrumentEvidence(last)) {
      const evidence = last.evidence
      const driver = evidence.instrument.driverLabel || evidence.instrument.driverId
      parts.push(
        'Последняя точка: timer t=' + last.t + ' с; значение кривой ' + last.g +
        ' г. BLE-весы ' + driver + ' сообщили исходное значение ' + evidence.deviceValueG +
        ' г; site tare offset ' + evidence.siteTareOffsetG +
        ' г (смещение тары приложения); device stable: ' + String(evidence.deviceStable) +
        '; BLE receivedAtMs=' + evidence.receivedAtMs +
        '. t — время на шкале таймера, receivedAtMs — время получения BLE notification.',
      )
    } else if (isValidWeightSample(last) && hasUnsupportedFutureEvidence(last)) {
      parts.push(
        'Последняя точка кривой: ' + last.t + ' с / ' + last.g +
        ' г; сохранено evidence неизвестной версии, которое не интерпретируется этой версией BrewMate. ' +
        'Тип прибора и смысл показания не утверждаются.',
      )
    } else if (isValidWeightSample(last)) {
      parts.push(
        'Последняя точка кривой: ' + last.t + ' с / ' + last.g +
        ' г; происхождение показания не указано.',
      )
    } else {
      parts.push('Последняя точка кривой повреждена или неполна и не включена в контекст.')
    }
  }

  if (Number.isFinite(log.finalG)) {
    const source = fieldSource(log, 'finalG')
    const isLastCurvePoint = isValidWeightSample(last) && log.finalG === last.g
    if (
      source?.kind === 'calculated' &&
      source.operation === 'last_curve_sample' &&
      isLastCurvePoint
    ) {
      parts.push(
        'finalG — расчётное значение; последняя сохранённая точка кривой: ' +
        log.finalG + ' г; это не отдельное измерение выхода напитка.',
      )
    } else {
      parts.push(
        'В BrewLog сохранено finalG ' + log.finalG + ' г (источник: ' +
        sourceLabel(log, 'finalG') +
        '); не интерпретировать как независимое измерение выхода напитка.',
      )
    }
  }

  if (hasUserReportedBrewLogField(log, 'rating')) {
    parts.push('Сенсорная оценка пользователя: ' + log.rating + '/5.')
  }
  if (hasUserReportedBrewLogField(log, 'taste')) {
    const taste = tasteLabels[log.taste!] ?? log.taste
    parts.push('Вкусовая отметка пользователя: ' + taste + '.')
  }
  if (log.notes) {
    const note = log.notes.slice(0, 300)
    parts.push(fieldSource(log, 'notes')?.kind === 'user_reported'
      ? 'Заметка пользователя: ' + note
      : 'Сохранённая заметка (источник: ' + sourceLabel(log, 'notes') + '): ' + note)
  }

  return parts
}

export function buildContext(
  route: Route,
  recipes: Recipe[],
  beans: BeanProfile[],
  logs: BrewLog[],
  beanSelection?: BeanRecipeSelection | null,
  transientPlan?: Recipe,
): string {
  if (route.name === 'timer' || route.name === 'edit') {
    const isTransient = route.name === 'edit' && !route.id && !route.preset && !!transientPlan
    const recipe = route.id ? recipes.find(item => item.id === route.id) : isTransient ? transientPlan : undefined
    if (!recipe) return ''
    const grind = formatGrind(recipe.grind)
    return boundedContext([
      ...(isTransient ? ['Исходный несохранённый план из карточки зерна; правки формы не включены.'] : []),
      ...(waterSnapshot(recipe.waterPlan) ? ['Плановая вода (выбранный профиль, не измерение чашки): ' + describeWater(recipe.waterPlan)] : []),
      waterContext(recipe.waterTdsBand),
      'Активный рецепт (план): ' + recipe.title + ', метод ' + recipe.method +
      ', ' + recipe.doseG + ' г кофе, ' + recipe.waterG + ' г воды, ' + recipe.tempC +
      ' °C' + (grind ? ', помол ' + grind : ', помол не указан'),
    ])
  }

  if (route.name === 'bean') {
    const bean = route.id ? beans.find(item => item.id === route.id) : undefined
    if (!bean) return ''

    const parts = ['Зерно: ' + (bean.name || 'без названия')]
    if (bean.origin) parts.push('регион ' + bean.origin)
    if (bean.process) parts.push('обработка ' + bean.process)
    if (bean.roastLevel) parts.push('обжарка ' + bean.roastLevel)

    if (beanSelection?.beanId === bean.id) {
      parts.push('Выбранные пользователем параметры для рекомендации:')
      parts.push('метод ' + (beanSelection.method ? METHODS[beanSelection.method].label : 'не выбран'))
      if (beanSelection.dose !== null) {
        const valid = Number.isFinite(beanSelection.dose) && beanSelection.dose >= 1 && beanSelection.dose <= 500
        parts.push('доза ' + beanSelection.dose + ' г' + (valid ? '' : ' (вне допустимого диапазона 1–500 г)'))
      } else {
        parts.push('доза не выбрана')
      }
      parts.push(waterSnapshot(beanSelection.waterPlan)
        ? 'Плановая вода (выбранный профиль): ' + describeWater(beanSelection.waterPlan)
        : beanSelection.water
        ? 'профиль воды: ' + WATER_PROFILES[beanSelection.water].label.replace(/^\S+\s/, '')
        : 'профиль воды не выбран')
    }
    return boundedContext(parts)
  }

  if (route.name === 'entry') {
    const log = route.id ? logs.find(item => item.id === route.id) : undefined
    if (!log) return ''
    const title = log.title || 'без названия'
    const contextTitle = title.length > MAX_BREWLOG_TITLE_CHARS
      ? title.slice(0, MAX_BREWLOG_TITLE_CHARS) + '… [название сокращено]'
      : title
    const recordedWater = log.method === 'moccamaster' ? actualCupWater(log) : waterSnapshot(log.waterSnapshot)
    return boundedContext([
      ...(waterSnapshot(log.waterPlan) ? ['Плановая вода: ' + describeWater(log.waterPlan)] : []),
      ...(recordedWater ? ['Записанная вода чашки (не независимое измерение): ' + describeWater(recordedWater)] : []),
      waterContext(log.waterTdsBand, sourceLabel(log, 'waterTdsBand')),
      'Запись BrewLog: ' + contextTitle +
      ' [' + sourceLabel(log, 'title') + '].',
      ...describeBrewLog(log),
    ])
  }

  return ''
}
