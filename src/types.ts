import type { RoasterSourceV1 } from './beans/roasterPlan'
import type { BeanElevationM } from './beans/beanFacts'
import type { GrindSize } from './grinders/size'
import type { WaterTdsBand } from './water/tds'

/* Как на вкус результат (отметка пользователя в журнале; необязательна) */
export type BrewTaste = 'sour' | 'bitter' | 'weak' | 'balanced'

export type SwitchValve = 'open' | 'closed'
export interface BrewStep { valve?: SwitchValve; duration: number; pourTo: number; note?: string }

/* Помол. Три независимых способа его описать (формат совместим с CoffeeJSON):
   настройка на конкретной кофемолке («22 клика»), уровень крупности и сама кофемолка.
   Настройки разных кофемолок между собой не конвертируются. */
export interface Grind {
  grinder?: { id: string; label?: string; profileId?: string }  // id из каталога или 'custom'
  setting?: string                          // как выражено на этой кофемолке
  size?: GrindSize
}

/* «Моя кофемолка»: какая она и какую настройку пользователь ставит для каждого уровня */
export interface GrinderProfile {
  grinder?: Grind['grinder']
  calibration: Partial<Record<GrindSize, string>>
  redClix?: boolean
}

export interface TrialMetadata {
  sourceLogId: string
  variable: 'grind' | 'dose'
  baselineTaste: BrewTaste
}

export interface HistoricalReference {
  sourceLogId: string
  sourceRating: number
}

export interface Recipe {
  /** User-attested URL for an explicitly associated V60 plan. Never fetched. */
  roasterSource?: RoasterSourceV1
  /** Where the saved starting plan came from and why. Additive: old recipes have none. */
  planOrigin?: {
    version: 1
    kind: 'history' | 'roaster' | 'base' | 'manual'
    source: string
    reason: string
    considered: string[]
    lotSourceUrl?: string
  }
  reference?: HistoricalReference
  trial?: TrialMetadata
  /** A one-variable V60 grinder trial requires its saved grinder profile at start/resume. */
  grindTrial?: true
  id: string; title: string; method: string;
  beanId?: string
  beanRoastDate?: string
  /** User-selected coarse TDS category only; not a measured value or GH/KH result. */
  waterTdsBand?: WaterTdsBand
  /** Planned composition only; never used as the actual water of a logged cup. */
  waterPlan?: import('./water/profiles').WaterSnapshot
  /** Intended water for this trial, distinct from the explicit cup selection. */
  waterTrialTarget?: import('./water/profiles').WaterSnapshot
  doseG: number; waterG: number; tempC: number; grind?: Grind;
  steps: BrewStep[]; favorite?: boolean; createdAt: number;
  updatedAt?: number; // время последней правки (для слияния при синхронизации)
}

/**
 * Evidence reported by a BLE scale for one accepted gram reading.
 * This records device-reported metadata, not calibration or measurement accuracy.
 */
export interface WeightSampleInstrumentEvidenceV1 {
  version: 1
  kind: 'instrument_reading'
  instrument: {
    type: 'scale'
    transport: 'web_bluetooth'
    driverId: string
    driverLabel?: string
  }
  sourceUnit: 'г'
  deviceValueG: number
  siteTareOffsetG: number
  deviceStable: boolean
  receivedAtMs: number
}

/** Latest accepted scale reading passed from the BLE boundary to the timer. */
export interface WeightSampleReading {
  g: number
  evidence?: WeightSampleInstrumentEvidenceV1
}

/* t — секунды от старта таймера; evidence.receivedAtMs — время получения BLE notification. */
export interface WeightSample extends WeightSampleReading {
  t: number
}

export type BrewLogProvenanceFieldV1 =
  | 'title' | 'method' | 'doseG' | 'waterG' | 'tempC' | 'grind' | 'steps'
  | 'beanId' | 'beanName' | 'beanRoastDate' | 'waterTdsBand'
  | 'startedAt' | 'durationS' | 'finalG' | 'rating' | 'taste' | 'notes'

export type BrewLogFieldSourceV1 =
  | {
      kind: 'recipe_snapshot'
      capturedAtMs: number
      recipeId: string
      recipeUpdatedAtMs?: number
    }
  | {
      kind: 'timer'
      capturedAtMs: number
      clock: 'app_wall_clock'
    }
  | {
      kind: 'derived'
      calculatedAtMs: number
      operation: 'created_at_minus_duration'
      version: 1
      inputs: ['createdAt', 'durationS']
    }
  | {
      kind: 'user_selected'
      capturedAtMs: number
      context: 'brew_context' | 'bean_association'
    }
  | {
      kind: 'user_reported'
      capturedAtMs: number
    }
  | {
      kind: 'user_edited'
      capturedAtMs: number
    }
  | {
      kind: 'calculated'
      calculatedAtMs: number
      operation: 'last_curve_sample'
      version: 1
      inputs: ['curve']
    }
  | {
      kind: 'estimated'
      estimatedAtMs: number
      method: string
      version: string
      inputs: string[]
    }

export interface BrewLogProvenanceV1 {
  version: 1
  fields?: Partial<Record<BrewLogProvenanceFieldV1, BrewLogFieldSourceV1>>
}

/* Запись в журнале завариваний. Рецепт и зерно скопированы «снимком»: рецепт
   можно потом изменить или удалить, а запись о том, что было сварено, остаётся. */
export interface BrewLog {
  provenance?: BrewLogProvenanceV1
  reference?: HistoricalReference
  trial?: TrialMetadata
  id: string
  recipeId?: string
  title: string
  method: string
  doseG: number
  waterG: number
  tempC: number
  grind?: Grind
  steps: BrewStep[]       // план из рецепта (для сравнения «план / факт»)
  beanId?: string
  beanName?: string
  beanRoastDate?: string
  /** Snapshot of the user's selected TDS category; absent means no category was selected. */
  waterTdsBand?: WaterTdsBand
  /** Water specified in the saved V60 or Switch plan, independent of the actual selection. */
  waterPlan?: import('./water/profiles').WaterSnapshot
  waterSnapshot?: import('./water/profiles').WaterSnapshot
  waterTrialTarget?: import('./water/profiles').WaterSnapshot
  startedAt: number
  durationS: number
  finalG?: number         // последняя точка кривой при подтверждённом provenance; legacy: источник неизвестен; не масса напитка
  curve?: WeightSample[]  // кривая веса по времени (только если были весы)
  rating?: number         // 1–5
  taste?: BrewTaste       // кисло / горько / водянисто / баланс
  notes?: string
  createdAt: number
  updatedAt?: number
}

/* Что таймер передаёт приложению при «Записать в журнал»; остальное (id, даты) добавляет App */
export type LogDraft = Pick<BrewLog,
  'recipeId' | 'title' | 'method' | 'doseG' | 'waterG' | 'tempC' | 'grind' | 'steps' | 'beanId' | 'beanRoastDate' | 'waterTdsBand' | 'waterPlan' | 'waterSnapshot' | 'waterTrialTarget' |
  'durationS' | 'finalG' | 'curve' | 'trial' | 'reference'>

export interface BeanProfile {
  id: string
  name: string
  origin?: string
  variety?: string
  /** Label altitude in metres above sea level; a single value has equal bounds. */
  elevationM?: BeanElevationM
  process?: string
  /** Original label wording, confirmed separately from the classified process. */
  processLabelText?: string
  roastLevel?: 'light' | 'medium' | 'dark'
  agtron?: number
  photoColor?: string
  roastDate?: string
  notes?: string
  createdAt: number
  updatedAt?: number
}

/* ---------- Каппинг ---------- */
export interface Defect {
  id: string
  type: 'taint' | 'fault'
  intensity: number
  cups: number
}

export interface CuppingLot {
  id: string
  name: string
  /** Version 2 distinguishes not-yet-rated attributes/cups (null) from an explicit score/pass. */
  assessmentVersion?: 2
  /** Old sessions need an explicit user review before their legacy score is shown. */
  legacyConfirmed?: boolean
  /** Explicitly confirms that cups were checked for defects, including none found. */
  defectsReviewed?: boolean
  quality: Record<string, number | null>
  cups: { sweetness: (boolean | null)[]; uniformity: (boolean | null)[]; clean: (boolean | null)[] }
  defects: Defect[]
  notes?: string
}

export interface CuppingSession {
  id: string
  title: string
  form: 'sca' | 'coe'
  createdAt: number
  updatedAt?: number
  lots: CuppingLot[]
}