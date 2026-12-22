import type { BrewLog, BrewStep, Recipe } from '../types'
import { GRIND_SIZES } from '../grinders/size'
import { TASTE_LABEL } from '../brewlog/taste'
import { hasCalculatedBrewLogFinalG, hasUserReportedBrewLogField } from '../brewlog/provenance'
import type { GrindSize } from '../grinders/size'
import { uid } from '../storage'
import type { WaterTdsBand } from '../water/tds'
import { recordedWaterDiffers, waterSnapshot } from '../water/profiles'

export interface DialInAdvice {
  title: string
  reason: string
  action: string
  confidence: 'starting-point' | 'no-change'
  sourceUrl: string
}

export interface TrialAssessment {
  verdict: 'promising' | 'worse' | 'mixed' | 'inconclusive'
  summary: string
  evidence: string[]
}

const COMPASS_URL = 'https://www.baristahustle.com/coffee-compass/'

function reportedRating(log: BrewLog): number | undefined {
  return hasUserReportedBrewLogField(log, 'rating') ? log.rating : undefined
}

function reportedTaste(log: BrewLog): BrewLog['taste'] {
  return hasUserReportedBrewLogField(log, 'taste') ? log.taste : undefined
}

export type TrialParameterKey = 'dose' | 'water' | 'temp' | 'grind' | 'steps' | 'recordedWater'

export interface TrialParameterChange {
  key: TrialParameterKey
  label: string
}

const TRIAL_PARAMETER_LABEL: Record<TrialParameterKey, string> = {
  recordedWater: 'профиль или показатели воды',
  dose: 'доза кофе',
  water: 'количество воды',
  temp: 'температура',
  grind: 'крупность помола',
  steps: 'этапы пролива',
}

function grindSignature(grind: BrewLog['grind']): string {
  return JSON.stringify({
    size: grind?.size ?? null,
    setting: grind?.setting ?? null,
    grinder: grind?.grinder?.id ?? null,
    profileId: grind?.grinder?.profileId ?? null,
  })
}

function analyticalSteps({ steps, method }: Pick<BrewLog, 'steps' | 'method'>) {
  return steps.map(step => ({
    duration: step.duration, pourTo: step.pourTo,
    ...(method === 'hario-switch' ? { valve: step.valve ?? null } : {}),
  }))
}

function stepsSignature(log: Pick<BrewLog, 'steps' | 'method'>): string {
  return JSON.stringify(analyticalSteps(log))
}

function changedRecordedWater(source: BrewLog, trial: BrewLog): boolean {
  if (source.method !== trial.method || (source.method !== 'v60' && source.method !== 'hario-switch')) return false
  const a = waterSnapshot(source.waterSnapshot)
  const b = waterSnapshot(trial.waterSnapshot)
  return Boolean(a && b && recordedWaterDiffers(a, b))
}

/** Recipe parameters that differ between a trial cup and its source cup. */
export function changedTrialParameters(source: BrewLog, trial: BrewLog): TrialParameterChange[] {
  const changed: TrialParameterChange[] = []
  if (source.doseG !== trial.doseG) changed.push({ key: 'dose', label: TRIAL_PARAMETER_LABEL.dose })
  if (source.waterG !== trial.waterG) changed.push({ key: 'water', label: TRIAL_PARAMETER_LABEL.water })
  if (source.tempC !== trial.tempC) changed.push({ key: 'temp', label: TRIAL_PARAMETER_LABEL.temp })
  if (grindSignature(source.grind) !== grindSignature(trial.grind)) changed.push({ key: 'grind', label: TRIAL_PARAMETER_LABEL.grind })
  if (stepsSignature(source) !== stepsSignature(trial)) changed.push({ key: 'steps', label: TRIAL_PARAMETER_LABEL.steps })
  if (changedRecordedWater(source, trial)) changed.push({ key: 'recordedWater', label: TRIAL_PARAMETER_LABEL.recordedWater })
  return changed
}

/** Changes beyond the single variable the trial declared; any result is confounded. */
export function extraTrialChanges(source: BrewLog, trial: BrewLog): TrialParameterChange[] {
  if (!trial.trial) return []
  return changedTrialParameters(source, trial).filter(change => change.key !== trial.trial!.variable)
}

function describeStoredFinalWeight(log: BrewLog): string | undefined {
  if (typeof log.finalG !== 'number' || !Number.isFinite(log.finalG)) return undefined
  const source = hasCalculatedBrewLogFinalG(log) ? 'последняя точка кривой' : 'источник не подтверждён'
  return `${log.finalG.toFixed(1)} г (${source})`
}

/**
 * Compare an experimental brew with its source. Never call a single cup proof:
 * rating/taste are sensory evidence; time and stored weight are context, not quality scores.
 */
export function assessTrialOutcome(source: BrewLog | undefined, trial: BrewLog): TrialAssessment {
  if (!source) return {
    verdict: 'inconclusive',
    summary: 'Исходная чашка не найдена: сравнение невозможно.',
    evidence: [],
  }

  const evidence: string[] = []
  const sourceGrinder = source.grind?.grinder?.id
  const trialGrinder = trial.grind?.grinder?.id
  const mismatch =
    source.method !== trial.method ||
    (source.beanId && source.beanId !== trial.beanId) ||
    (source.beanRoastDate && source.beanRoastDate !== trial.beanRoastDate) ||
    (sourceGrinder && sourceGrinder !== trialGrinder) ||
    (source.grind?.grinder?.profileId !== trial.grind?.grinder?.profileId) ||
    source.waterTdsBand !== trial.waterTdsBand
  if (mismatch) return {
    verdict: 'inconclusive',
    summary: 'Эти чашки различаются по зерну, методу, дате обжарки, кофемолке или выбранной категории TDS. Их нельзя считать чистым сравнением эксперимента.',
    evidence: ['Сначала выровняй контекст: зерно, метод, обжарка, кофемолка и категория TDS.'],
  }

  const extraChanges = extraTrialChanges(source, trial)
  if (extraChanges.length > 0) return {
    verdict: 'inconclusive',
    summary: `Проба изменила не только заявленный параметр (${TRIAL_PARAMETER_LABEL[trial.trial!.variable]}): также ${extraChanges.map(change => change.label).join(', ')}. Результат нельзя приписать одному изменению.`,
    evidence: ['Измени только один параметр за раз и повтори чашку.'],
  }

  const sourceRating = reportedRating(source)
  const trialRating = reportedRating(trial)
  const sourceTaste = reportedTaste(source)
  const trialTaste = reportedTaste(trial)
  const ratingDelta = sourceRating !== undefined && trialRating !== undefined
    ? trialRating - sourceRating
    : undefined
  if (ratingDelta !== undefined) {
    evidence.push(`Оценка: ${sourceRating}/5 → ${trialRating}/5 (${ratingDelta > 0 ? '+' : ''}${ratingDelta})`)
  }
  if (sourceTaste && trialTaste) {
    evidence.push(`Вкус: ${TASTE_LABEL[sourceTaste]} → ${TASTE_LABEL[trialTaste]}`)
  }
  if (source.durationS > 0 && trial.durationS > 0) {
    const delta = trial.durationS - source.durationS
    evidence.push(`Время: ${source.durationS} → ${trial.durationS} с (${delta > 0 ? '+' : ''}${delta} с)`)
  }
  const sourceWeight = describeStoredFinalWeight(source)
  const trialWeight = describeStoredFinalWeight(trial)
  if (sourceWeight !== undefined && trialWeight !== undefined) {
    evidence.push(`Сохранённый вес: ${sourceWeight} → ${trialWeight}. Это не подтверждённая масса напитка.`)
  }

  const tasteImproved = Boolean(sourceTaste && trialTaste &&
    sourceTaste !== 'balanced' && trialTaste === 'balanced')
  const ratingImproved = ratingDelta !== undefined && ratingDelta > 0
  const ratingWorse = ratingDelta !== undefined && ratingDelta < 0
  const tasteWorse = Boolean(sourceTaste && trialTaste &&
    sourceTaste === 'balanced' && trialTaste !== 'balanced')
  const hasComparableTaste = sourceTaste !== undefined && trialTaste !== undefined

  // A higher numeric rating alone cannot imply balanced taste when taste provenance is absent.
  if ((ratingImproved && hasComparableTaste && !tasteWorse) || (tasteImproved && !ratingWorse)) return {
    verdict: 'promising',
    summary: 'Есть положительный сигнал. Повтори пробу с тем же зерном и методом, прежде чем считать настройку подтверждённой.',
    evidence,
  }
  if (ratingWorse || tasteWorse) return {
    verdict: 'worse',
    summary: 'Результат выглядит хуже исходного. Рассмотри возврат к исходной настройке; одна чашка всё ещё не доказывает причинность.',
    evidence,
  }
  if (ratingDelta !== undefined && ratingDelta === 0 && sourceTaste && trialTaste && sourceTaste === trialTaste) return {
    verdict: 'mixed',
    summary: 'Заметного улучшения по записанным сенсорным данным нет. Не меняй дополнительные параметры одновременно.',
    evidence,
  }
  return {
    verdict: 'inconclusive',
    summary: 'Недостаточно сопоставимых сенсорных данных. Отметь вкус и оценку обеих чашек; время и сохранённый вес сами по себе не говорят, какая чашка вкуснее.',
    evidence,
  }
}

function increasedDose(doseG: number): number | undefined {
  const next = Math.round(doseG * 1.05 * 10) / 10
  return doseG > 0 && Number.isFinite(next) && next > doseG ? next : undefined
}

/** Conservative next-cup advice based on logged sensory outcome. */
export function diagnoseNextCup(log: BrewLog): DialInAdvice {
  const taste = reportedTaste(log)
  if (!taste) return {
    title: 'Сначала оцени вкус',
    reason: 'Сохранённая отметка вкуса отсутствует или её происхождение не подтверждено, поэтому выбирать направление настройки пока нельзя.',
    action: 'Не меняй параметры по старой неподтверждённой отметке. Подтверди вкус после новой чашки, затем выбери один параметр для проверки.',
    confidence: 'no-change',
    sourceUrl: COMPASS_URL,
  }
  if (taste === 'sour') return {
    title: 'Проверить экстракцию',
    reason: 'Кислота сама по себе не доказывает недоэкстракцию, но это разумная первая гипотеза при отсутствии других данных.',
    action: 'На следующей чашке сделай помол на один небольшой шаг мельче. Не меняй одновременно температуру, дозу и пропорцию.',
    confidence: 'starting-point',
    sourceUrl: COMPASS_URL,
  }
  if (taste === 'bitter') return {
    title: 'Проверить чрезмерную экстракцию',
    reason: 'Горечь может быть связана с экстракцией, но также с обжаркой и самим зерном; меняем только один параметр, чтобы проверить гипотезу.',
    action: 'На следующей чашке сделай помол на один небольшой шаг крупнее. Не задавай универсальное число кликов: используй шкалу выбранной кофемолки.',
    confidence: 'starting-point',
    sourceUrl: COMPASS_URL,
  }
  if (taste === 'weak') {
    const target = increasedDose(log.doseG)
    if (target === undefined) return {
      title: 'Проверить дозу',
      reason: 'При такой дозе нельзя надёжно рассчитать следующий шаг с точностью до 0,1 г.',
      action: 'Сверь дозу в журнале с фактической массой кофе.',
      confidence: 'no-change',
      sourceUrl: COMPASS_URL,
    }
    return {
      title: 'Проверить крепость напитка',
      reason: 'Водянистость чаще требует проверить концентрацию, а не автоматически менять помол: слабая чашка не равна недоэкстрагированной.',
      action: `Оставь воду, помол и температуру без изменений, увеличь дозу кофе примерно на 5% (с ${log.doseG} до ${target} г).`,
      confidence: 'starting-point',
      sourceUrl: COMPASS_URL,
    }
  }
  return {
    title: 'Не менять рецепт',
    reason: 'Для сбалансированной чашки нет сенсорного основания менять настройки.',
    action: 'Сохрани текущий рецепт как контрольный. Меняй параметры только при наличии конкретной цели.',
    confidence: 'no-change',
    sourceUrl: COMPASS_URL,
  }
}

function adjacentSize(size: GrindSize | undefined, direction: -1 | 1): GrindSize | undefined {
  if (!size) return undefined
  const index = GRIND_SIZES.indexOf(size)
  if (index < 0) return undefined
  const next = index + direction
  if (next < 0 || next >= GRIND_SIZES.length) return undefined
  return GRIND_SIZES[next]
}

/** Creates a separate, explicitly experimental recipe; the source log is never mutated. */
export function makeTrialRecipe(log: BrewLog): Recipe | undefined {
  const taste = reportedTaste(log)
  if (!taste || taste === 'balanced') return undefined
  const now = Date.now()
  const base: Recipe = {
    id: uid(),
    title: `Проба · ${log.title}`,
    method: log.method,
    beanId: log.beanId,
    beanRoastDate: log.beanRoastDate,
    waterTdsBand: log.waterTdsBand,
    doseG: log.doseG,
    waterG: log.waterG,
    tempC: log.tempC,
    grind: log.grind ? { ...log.grind } : undefined,
    steps: log.steps.map((s: BrewStep) => ({ ...s })),
    createdAt: now,
    updatedAt: now,
    trial: {
      sourceLogId: log.id,
      variable: taste === 'weak' ? 'dose' : 'grind',
      baselineTaste: taste,
    },
  }

  if (taste === 'sour' || taste === 'bitter') {
    const direction = taste === 'sour' ? -1 : 1
    const size = adjacentSize(log.grind?.size, direction)
    if (log.grind && size) {
      // A dial setting for the previous particle-size target is not valid for the new target.
      base.grind = { ...log.grind, size, setting: undefined }
    } else {
      // Without a known size, keep the record honest and ask for a small manual adjustment.
      base.grind = log.grind ? { grinder: log.grind.grinder } : undefined
    }
  } else if (taste === 'weak') {
    const target = increasedDose(log.doseG)
    if (target === undefined) return undefined
    base.doseG = target
  }
  return base
}

export interface NextExperimentPlan {
  kind: 'adjust' | 'repeat' | 'stop'
  title: string
  reason: string
  recipe?: Recipe
}

/**
 * Choose a next step from recorded sensory feedback. This is deliberately
 * conservative: repeat a balanced experimental cup before promoting it, change
 * one variable for a non-balanced cup, and avoid suggesting an already-tried
 * adjustment as if it were new.
 */
export function planNextExperiment(log: BrewLog, history: BrewLog[]): NextExperimentPlan {
  const taste = reportedTaste(log)
  if (!taste) return {
    kind: 'stop',
    title: 'Сначала оцени вкус',
    reason: 'Без сенсорной отметки нельзя обоснованно выбирать следующий эксперимент.',
  }

  const rootId = log.trial?.sourceLogId ?? log.id
  const root = history.find(item => item.id === rootId) ?? log
  if (log.waterTdsBand !== root.waterTdsBand) return {
    kind: 'stop',
    title: 'Сначала выровнять контекст воды',
    reason: 'Категория TDS отличается от исходной чашки. Не объединяй эти результаты в одну экспериментальную серию.',
  }
  if (root !== log && extraTrialChanges(root, log).length > 0) return {
    kind: 'stop',
    title: 'Сначала изолировать один параметр',
    reason: 'Эта проба изменила несколько параметров относительно исходной чашки. Следующий шаг не будет однофакторным, пока не повторена чистая проба с одним изменением.',
  }
  if (taste === 'balanced') {
    const recipe: Recipe = {
      id: uid(),
      title: `Повтор для проверки · ${log.title}`,
      method: log.method,
      beanId: log.beanId,
      beanRoastDate: log.beanRoastDate,
      waterTdsBand: log.waterTdsBand,
      doseG: log.doseG,
      waterG: log.waterG,
      tempC: log.tempC,
      grind: log.grind ? { ...log.grind } : undefined,
      steps: log.steps.map(step => ({ ...step })),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      trial: {
        sourceLogId: rootId,
        variable: log.trial?.variable ?? 'grind',
        baselineTaste: reportedTaste(root) ?? taste,
      },
    }
    return {
      kind: 'repeat',
      title: 'Повторить без изменений',
      reason: 'Баланс — положительный сигнал, но не доказательство. Повтори ту же настройку и оцени вкус до изменения параметров.',
      recipe,
    }
  }

  const candidate = makeTrialRecipe(log)
  if (!candidate) return {
    kind: 'stop',
    title: 'Не менять рецепт вслепую',
    reason: 'Для текущей отметки нет безопасного однофакторного шага. Проверь контекст и запиши более точную сенсорную заметку.',
  }

  candidate.trial = {
    sourceLogId: rootId,
    variable: taste === 'weak' ? 'dose' : 'grind',
    baselineTaste: reportedTaste(root) ?? taste,
  }

  const candidateSignature = trialSignature({
    ...log,
    ...candidate,
    id: '__candidate__',
    trial: candidate.trial,
    startedAt: 0,
    durationS: 0,
    createdAt: candidate.createdAt,
  } as BrewLog)
  const alreadyTried = history.some(item =>
    item.id !== log.id &&
    item.trial?.sourceLogId === rootId &&
    trialSignature(item) === candidateSignature,
  )
  if (alreadyTried) return {
    kind: 'repeat',
    title: 'Повторить проверенный шаг',
    reason: 'Такой вариант уже пробовали. Вместо повторного изменения параметров повтори текущую настройку, чтобы проверить воспроизводимость.',
    recipe: {
      ...candidate,
      title: `Повтор для проверки · ${log.title}`,
      doseG: log.doseG,
      waterG: log.waterG,
      tempC: log.tempC,
      grind: log.grind ? { ...log.grind } : undefined,
      steps: log.steps.map(step => ({ ...step })),
      trial: {
        sourceLogId: rootId,
        variable: log.trial?.variable ?? candidate.trial!.variable,
        baselineTaste: reportedTaste(root) ?? taste,
      },
    },
  }

  return {
    kind: 'adjust',
    title: 'Изменить один параметр',
    reason: 'Предлагается один небольшой шаг, чтобы результат можно было интерпретировать. Сохрани дозу, температуру и остальные параметры.',
    recipe: candidate,
  }
}

/**
 * Finds a prior high-rated balanced cup for the same bean and brewing method.
 * Requires a stable bean identifier/name match; never compares unrelated coffees.
 */
export function findBestComparableBrew(
  current: BrewLog,
  history: BrewLog[],
  context: { grinderId?: string; roastDate?: string; waterTdsBand?: WaterTdsBand } = {},
): BrewLog | undefined {
  const hasBeanIdentity = Boolean(current.beanId || current.beanName)
  if (!hasBeanIdentity) return undefined
  return history
    .filter(candidate => {
      if (candidate.id === current.id || candidate.method !== current.method) return false
      const sameBean = current.beanId
        ? candidate.beanId === current.beanId
        : !candidate.beanId && candidate.beanName === current.beanName
      const sameGrinder = !Object.prototype.hasOwnProperty.call(context, 'grinderId') ||
        (candidate.grind?.grinder?.id ?? undefined) === context.grinderId
      const sameRoast = !Object.prototype.hasOwnProperty.call(context, 'roastDate') ||
        candidate.beanRoastDate === context.roastDate
      const sameWaterTdsBand = !Object.prototype.hasOwnProperty.call(context, 'waterTdsBand') ||
        candidate.waterTdsBand === context.waterTdsBand
      return sameBean && sameGrinder && sameRoast && sameWaterTdsBand &&
        reportedRating(candidate) !== undefined && reportedRating(candidate)! >= 4 && reportedTaste(candidate) === 'balanced'
    })
    .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || b.startedAt - a.startedAt)[0]
}


/**
 * Build an explicitly user-selected recipe from the best logged balanced cup
 * for the same bean name and method. Historical values are preserved proportionally;
 * this is a starting point, not an automatic override of the local recommendation.
 */
export function recipeFromBestHistoricalBrew(
  bean: { id: string; name: string },
  method: string,
  doseG: number,
  history: BrewLog[],
  context: { grinderId?: string; roastDate?: string; waterTdsBand?: WaterTdsBand } = {},
): Recipe | undefined {
  const name = bean.name.trim().toLocaleLowerCase()
  if (!name || !Number.isFinite(doseG) || doseG <= 0) return undefined
  const reference = history
    .filter(log =>
      log.method === method &&
      (!Object.prototype.hasOwnProperty.call(context, 'grinderId') || (log.grind?.grinder?.id ?? undefined) === context.grinderId) &&
      (!Object.prototype.hasOwnProperty.call(context, 'roastDate') || log.beanRoastDate === context.roastDate) &&
      (!Object.prototype.hasOwnProperty.call(context, 'waterTdsBand') || log.waterTdsBand === context.waterTdsBand) &&
      reportedRating(log) !== undefined && reportedRating(log)! >= 4 &&
      reportedTaste(log) === 'balanced' &&
      (log.beanId === bean.id || (!log.beanId && log.beanName?.trim().toLocaleLowerCase() === name)),
    )
    .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || b.startedAt - a.startedAt)[0]
  if (!reference) return undefined

  const scale = doseG / reference.doseG
  const waterG = Math.round(reference.waterG * scale)
  const now = Date.now()
  return {
    id: uid(),
    title: `${bean.name} · проверенный ориентир · ${reference.rating}/5`,
    reference: { sourceLogId: reference.id, sourceRating: reference.rating! },
    method: reference.method,
    beanId: bean.id,
    beanRoastDate: context.roastDate,
    waterTdsBand: reference.waterTdsBand,
    doseG,
    waterG,
    tempC: reference.tempC,
    grind: reference.grind ? { ...reference.grind } : undefined,
    steps: reference.steps.map(step => ({
      ...step,
      pourTo: Math.round(step.pourTo * scale),
    })),
    createdAt: now,
    updatedAt: now,
  }
}


export interface RepeatabilityAssessment {
  status: 'repeatable-signal' | 'promising' | 'inconsistent' | 'insufficient'
  trials: number
  positive: number
  worse: number
  unchanged: number
  summary: string
}

/**
 * Assess repeated taste signals across independent recorded trials of one hypothesis.
 * This is a BrewMate product heuristic (at least 3 trials with confirmed taste and a 2/3
 * positive share with no recorded deterioration), not a statistical test or a causal experiment.
 */
function trialSignature(log: BrewLog): string {
  return JSON.stringify({
    variable: log.trial?.variable,
    doseG: log.doseG,
    waterG: log.waterG,
    tempC: log.tempC,
    grindSize: log.grind?.size,
    grinderId: log.grind?.grinder?.id,
    grinderProfileId: log.grind?.grinder?.profileId,
    grinderSetting: log.grind?.setting,
    waterTdsBand: log.waterTdsBand,
    steps: analyticalSteps(log),
  })
}

export function assessTrialRepeatability(
  source: BrewLog,
  history: BrewLog[],
  targetTrial?: BrewLog,
): RepeatabilityAssessment {
  const sourceRating = reportedRating(source)
  const sourceTaste = reportedTaste(source)
  if (sourceTaste === undefined) return {
    status: 'insufficient', trials: 0, positive: 0, worse: 0, unchanged: 0,
    summary: 'Для повторяемости нужна исходная чашка с подтверждённой вкусовой отметкой; числовая оценка может дополнить сравнение, но не обязательна.',
  }

  const referenceTrial = targetTrial?.trial
    ? targetTrial
    : history.find(log => log.trial?.sourceLogId === source.id)
  const targetSignature = referenceTrial?.trial ? trialSignature(referenceTrial) : undefined
  const trials = history.filter(log =>
    log.trial?.sourceLogId === source.id &&
    (!targetSignature || trialSignature(log) === targetSignature) &&
    (!referenceTrial?.trial || log.trial?.variable === referenceTrial.trial.variable) &&
    extraTrialChanges(source, log).length === 0 &&
    source.grind?.grinder?.profileId === log.grind?.grinder?.profileId &&
    !changedRecordedWater(source, log) &&
    log.waterTdsBand === source.waterTdsBand &&
    (!referenceTrial?.trial || referenceTrial.waterTdsBand === source.waterTdsBand) &&
    log.method === source.method &&
    log.id !== source.id &&
    (source.beanId ? log.beanId === source.beanId : log.beanName === source.beanName) &&
    log.method === source.method &&
    (source.beanRoastDate ? log.beanRoastDate === source.beanRoastDate : !log.beanRoastDate) &&
    (source.grind?.grinder?.id ? log.grind?.grinder?.id === source.grind.grinder.id : !log.grind?.grinder?.id) &&
    reportedTaste(log) !== undefined,
  )

  let positive = 0
  let worse = 0
  let unchanged = 0
  for (const trial of trials) {
    const trialRating = reportedRating(trial)
    const trialTaste = reportedTaste(trial)!
    const ratingDelta = sourceRating !== undefined && trialRating !== undefined
      ? trialRating - sourceRating
      : undefined
    const tasteImproved = sourceTaste !== 'balanced' && trialTaste === 'balanced'
    const tasteWorse = sourceTaste === 'balanced' && trialTaste !== 'balanced'
    if ((ratingDelta !== undefined && ratingDelta > 0 && !tasteWorse) ||
      (tasteImproved && !(ratingDelta !== undefined && ratingDelta < 0))) positive++
    else if ((ratingDelta !== undefined && ratingDelta < 0) || tasteWorse) worse++
    else unchanged++
  }

  if (trials.length < 3) return {
    status: 'insufficient', trials: trials.length, positive, worse, unchanged,
    summary: `Для оценки повторяемости нужно минимум 3 записанные пробы с подтверждённой вкусовой отметкой. Сейчас доступно: ${trials.length}.`,
  }

  const positiveShare = positive / trials.length
  if (positiveShare >= 2 / 3 && worse === 0) return {
    status: 'repeatable-signal', trials: trials.length, positive, worse, unchanged,
    summary: 'Внутренняя эвристика BrewMate (минимум 3 пробы с подтверждённой вкусовой отметкой, не менее 2/3 положительных и без отмеченного ухудшения) показывает повторяемый практический сигнал в этих условиях. Это не статистическая проверка и не доказывает причинность или универсальность настройки.',
  }
  if (positiveShare >= 2 / 3) return {
    status: 'promising', trials: trials.length, positive, worse, unchanged,
    summary: 'По внутренней эвристике BrewMate большинство проб положительные, но есть отмеченное ухудшение. Это предварительный практический сигнал, а не статистический вывод; настройку пока рано считать устойчивой.',
  }
  if (worse > positive) return {
    status: 'inconsistent', trials: trials.length, positive, worse, unchanged,
    summary: 'Записанные результаты не показывают устойчивого улучшения по эвристике BrewMate. Проверь сопоставимость дозы, воды, зерна и техники перед дальнейшими изменениями; это не причинный вывод.',
  }
  return {
    status: 'inconsistent', trials: trials.length, positive, worse, unchanged,
    summary: 'Результаты смешанные: эвристика BrewMate пока не показывает устойчивого положительного сигнала. Это не статистическая оценка и не доказательство причинности.',
  }
}


export interface TrialEvidenceConfidence {
  status: 'hypothesis' | 'preliminary' | 'repeatable'
  ratedTrials: number
  balancedTrials: number
  meanRating?: number
  ratingRange?: [number, number]
  summary: string
}

/**
 * Grade evidence for one exact recipe signature. Only records with both a taste
 * label and a 1–5 rating count; repeated settings show consistency, not causality.
 */
export function assessTrialEvidenceConfidence(
  source: BrewLog,
  history: BrewLog[],
  targetTrial: BrewLog,
): TrialEvidenceConfidence {
  if (!targetTrial.trial) return {
    status: 'hypothesis', ratedTrials: 0, balancedTrials: 0,
    summary: 'Это пока гипотеза: запись не привязана к экспериментальной серии.',
  }
  const signature = trialSignature(targetTrial)
  const rated = history.filter(log =>
    log.trial?.sourceLogId === source.id &&
    log.trial.variable === targetTrial.trial!.variable &&
    trialSignature(log) === signature &&
    extraTrialChanges(source, log).length === 0 &&
    source.grind?.grinder?.profileId === log.grind?.grinder?.profileId &&
    !changedRecordedWater(source, log) &&
    log.waterTdsBand === source.waterTdsBand &&
    log.method === source.method &&
    (source.beanId ? log.beanId === source.beanId : log.beanName === source.beanName) &&
    (source.beanRoastDate ? log.beanRoastDate === source.beanRoastDate : !log.beanRoastDate) &&
    (source.grind?.grinder?.id ? log.grind?.grinder?.id === source.grind.grinder.id : !log.grind?.grinder?.id) &&
    reportedTaste(log) !== undefined &&
    reportedRating(log) !== undefined
  )
  const ratings = rated.map(log => reportedRating(log)!)
  const balancedTrials = rated.filter(log => reportedTaste(log) === 'balanced').length
  const meanRating = ratings.length
    ? Math.round((ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length) * 100) / 100
    : undefined
  const ratingRange: [number, number] | undefined = ratings.length
    ? [Math.min(...ratings), Math.max(...ratings)]
    : undefined

  if (rated.length >= 3 && balancedTrials === rated.length && ratingRange![1] - ratingRange![0] <= 1) return {
    status: 'repeatable', ratedTrials: rated.length, balancedTrials, meanRating, ratingRange,
    summary: 'Внутренняя эвристика BrewMate: минимум 3 чашки одной точной настройки, все отмечены как сбалансированные, диапазон оценок не более 1 балла. Это поддерживает практическую повторяемость в записанных условиях, но не является статистическим подтверждением и не доказывает причинность.',
  }
  if (rated.length >= 2 && balancedTrials >= 2 && (ratingRange![1] - ratingRange![0] <= 1)) return {
    status: 'preliminary', ratedTrials: rated.length, balancedTrials, meanRating, ratingRange,
    summary: 'По предварительной эвристике BrewMate есть положительный сигнал: несколько чашек отмечены как сбалансированные, оценки близки. Нужны дополнительные повторы; причинность не установлена.',
  }
  return {
    status: 'hypothesis', ratedTrials: rated.length, balancedTrials, meanRating, ratingRange,
    summary: rated.length === 0
      ? 'Пока нет чашек с одновременно записанными вкусом и оценкой для этой точной настройки. Текущая классификация остаётся гипотезой.'
      : 'По внутренней эвристике BrewMate данных пока недостаточно для повторяемого сигнала. Продолжай фиксировать и вкус, и оценку, не смешивая разные настройки; причинность не установлена.',
  }
}


export interface BeanHistoryEvidence {
  brews: number
  ratedBrews: number
  balancedBrews: number
  meanRating?: number
  meanRatio?: number
  ratioRange?: [number, number]
  medianTempC?: number
  tempRange?: [number, number]
  confidence: 'insufficient' | 'early-signal' | 'repeatable'
  confidenceNote: string
  grindSizes: string[]
  roastDate?: string
}

/**
 * Summarize only comparable brews: exact bean identity, method, grinder model and
 * roast-date snapshot. Missing historical snapshots are not silently treated as matches.
 */
export function summarizeBeanHistory(
  bean: { id: string; roastDate?: string },
  method: string,
  grinderId: string | undefined,
  history: BrewLog[],
  waterTdsBand: WaterTdsBand | undefined = undefined,
): BeanHistoryEvidence {
  const comparable = history.filter(log =>
    log.beanId === bean.id &&
    log.method === method &&
    (log.grind?.grinder?.id ?? undefined) === grinderId &&
    (bean.roastDate ? log.beanRoastDate === bean.roastDate : !log.beanRoastDate) &&
    log.waterTdsBand === waterTdsBand,
  )
  const rated = comparable.filter(log => reportedRating(log) !== undefined)
  const pairedSensory = comparable.filter(log =>
    reportedRating(log) !== undefined && reportedTaste(log) !== undefined,
  )
  const temps = comparable.map(log => log.tempC).filter(Number.isFinite).sort((a, b) => a - b)
  const ratios = comparable.filter(log => log.doseG > 0 && log.waterG > 0).map(log => log.waterG / log.doseG).sort((a, b) => a - b)
  const sizes = [...new Set(comparable.map(log => log.grind?.size).filter((v): v is GrindSize => Boolean(v)))]
  const balancedRated = pairedSensory.filter(log => reportedTaste(log) === 'balanced' && (reportedRating(log) ?? 0) >= 4).length
  const confidence: BeanHistoryEvidence['confidence'] =
    pairedSensory.length >= 3 && balancedRated / pairedSensory.length >= 2 / 3 ? 'repeatable'
      : pairedSensory.length >= 2 ? 'early-signal' : 'insufficient'
  const confidenceNote = confidence === 'repeatable'
    ? 'Внутренняя эвристика BrewMate (минимум 3 оценённые чашки и не менее 2/3 с отметкой balanced и рейтингом ≥4/5) показывает повторяющийся положительный сигнал только для сопоставимых условий. Это не статистическое подтверждение и не доказывает причинность.'
    : confidence === 'early-signal'
      ? 'Есть первые данные по эвристике BrewMate, но их недостаточно для повторяемого сигнала. Используй их как ориентир, а не как подтверждённый профиль; причинность не установлена.'
      : 'Пока недостаточно оценённых чашек, чтобы судить о повторяемости. Рецепт остаётся стартовой гипотезой.'
  return {
    brews: comparable.length,
    confidence,
    confidenceNote,
    ratedBrews: rated.length,
    balancedBrews: comparable.filter(log => reportedTaste(log) === 'balanced').length,
    meanRating: rated.length ? Math.round((rated.reduce((sum, log) => sum + (reportedRating(log) ?? 0), 0) / rated.length) * 10) / 10 : undefined,
    meanRatio: ratios.length ? Math.round((ratios.reduce((sum, value) => sum + value, 0) / ratios.length) * 10) / 10 : undefined,
    ratioRange: ratios.length ? [ratios[0], ratios[ratios.length - 1]] : undefined,
    medianTempC: temps.length ? (temps.length % 2 ? temps[(temps.length - 1) / 2] : (temps[temps.length / 2 - 1] + temps[temps.length / 2]) / 2) : undefined,
    tempRange: temps.length ? [temps[0], temps[temps.length - 1]] : undefined,
    grindSizes: sizes,
    roastDate: bean.roastDate,
  }
}
