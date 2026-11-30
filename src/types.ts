import type { GrindSize } from './grinders/size'
import type { WaterTdsBand } from './water/tds'

/* Как на вкус результат (отметка пользователя в журнале; необязательна) */
export type BrewTaste = 'sour' | 'bitter' | 'weak' | 'balanced'

export interface BrewStep { duration: number; pourTo: number; note?: string }

/* Помол. Три независимых способа его описать (формат совместим с CoffeeJSON):
   настройка на конкретной кофемолке («22 клика»), уровень крупности и сама кофемолка.
   Настройки разных кофемолок между собой не конвертируются. */
export interface Grind {
  grinder?: { id: string; label?: string }  // id из каталога или 'custom'
  setting?: string                          // как выражено на этой кофемолке
  size?: GrindSize
}

/* «Моя кофемолка»: какая она и какую настройку пользователь ставит для каждого уровня */
export interface GrinderProfile {
  grinder?: { id: string; label?: string }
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
  reference?: HistoricalReference
  trial?: TrialMetadata
  id: string; title: string; method: string;
  beanId?: string
  beanRoastDate?: string
  /** User-selected coarse TDS category only; not a measured value or GH/KH result. */
  waterTdsBand?: WaterTdsBand
  doseG: number; waterG: number; tempC: number; grind?: Grind;
  steps: BrewStep[]; favorite?: boolean; createdAt: number;
  updatedAt?: number; // время последней правки (для слияния при синхронизации)
}

/* Точка кривой пролива: t — секунды от старта таймера, g — вес нетто, г */
export interface WeightSample { t: number; g: number }

/* Запись в журнале завариваний. Рецепт и зерно скопированы «снимком»: рецепт
   можно потом изменить или удалить, а запись о том, что было сварено, остаётся. */
export interface BrewLog {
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
  startedAt: number
  durationS: number
  finalG?: number         // фактический вес в конце (с весов)
  curve?: WeightSample[]  // кривая веса по времени (только если были весы)
  rating?: number         // 1–5
  taste?: BrewTaste       // кисло / горько / водянисто / баланс
  notes?: string
  createdAt: number
  updatedAt?: number
}

/* Что таймер передаёт приложению при «Записать в журнал»; остальное (id, даты) добавляет App */
export type LogDraft = Pick<BrewLog,
  'recipeId' | 'title' | 'method' | 'doseG' | 'waterG' | 'tempC' | 'grind' | 'steps' | 'beanId' | 'beanRoastDate' | 'waterTdsBand' |
  'durationS' | 'finalG' | 'curve' | 'trial' | 'reference'>

export interface BeanProfile {
  id: string
  name: string
  origin?: string
  process?: string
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