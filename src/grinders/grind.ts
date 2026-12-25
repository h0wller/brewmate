import type { Grind } from '../types'
import { SIZE_LABEL, isGrindSize } from './size'
import { findGrinder } from './catalog'

const str = (v: unknown, max = 200): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined

const validProfileId = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)

/* Приводит что угодно к Grind. Старые рецепты хранили помол строкой
   («Comandante 24 клика») — она становится настройкой как есть. */
export function normalizeGrind(v: unknown): Grind | undefined {
  if (typeof v === 'string') {
    const setting = str(v)
    return setting ? { setting } : undefined
  }
  if (!v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  const g: Grind = {}
  const gr = o.grinder
  if (gr && typeof gr === 'object') {
    const id = str((gr as Record<string, unknown>).id, 80)
    const { label, profileId } = gr as Record<string, unknown>
    if (id) g.grinder = { id, label: str(label, 120), ...(validProfileId(profileId) ? { profileId } : {}) }
  }
  const setting = str(o.setting)
  if (setting) g.setting = setting
  if (isGrindSize(o.size)) g.size = o.size
  return g.grinder || g.setting || g.size ? g : undefined
}

// A display projection is not a lossless copy. Use the same criterion at
// every boundary that would replace stored recipes with that projection.
export function hasHiddenGrindFieldsInObject(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const raw = value as Record<string, unknown>
  const known = normalizeGrind(raw)
  const hidden = (object: object, projection?: object) =>
    Object.entries(object).some(([key, child]) => {
      if (child === undefined) return false
      if (!projection || !Object.hasOwn(projection, key)) return true
      // normalizeGrind creates an own label: undefined even for an incompatible
      // object-valued label. JSON would omit it, so ownership is not retention.
      // An existing blank string label is intentionally normalized away.
      return (projection as Record<string, unknown>)[key] === undefined &&
        !(typeof child === 'string' && !child.trim())
    })
  return hidden(raw, known) || (!!raw.grinder && typeof raw.grinder === 'object' && hidden(raw.grinder, known?.grinder))
}

export function hasHiddenRecipeGrindFields(data: unknown): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false
  const recipes = (data as Record<string, unknown>).recipes
  return Array.isArray(recipes) && recipes.some(recipe =>
    recipe && typeof recipe === 'object' && hasHiddenGrindFieldsInObject((recipe as Record<string, unknown>).grind))
}

/* Привести поле grind у записи (рецепт, запись журнала) к актуальному виду */
/* принимает любой объект: у записи без поля grind возвращает её же */
export const migrateGrind = <T extends object>(x: T): T =>
  (x as { grind?: unknown }).grind === undefined
    ? x
    : { ...x, grind: normalizeGrind((x as { grind?: unknown }).grind) }

/* Do not turn partially broken journal settings into a usable snapshot. */
export function readSnapshotGrind(value: unknown): Grind | undefined {
  if (typeof value === 'string') return normalizeGrind(value)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const { size, setting, grinder } = value as Record<string, unknown>
  if ((size !== undefined && !isGrindSize(size)) ||
    (setting !== undefined && !str(setting))) return
  if (grinder !== undefined) {
    if (!grinder || typeof grinder !== 'object' || Array.isArray(grinder)) return
    const { id, label } = grinder as Record<string, unknown>
    if (!str(id) || (label !== undefined && typeof label !== 'string')) return
  }
  return normalizeGrind(value)
}

// The picker stores the catalogue label by default. It cannot identify a profile.
export function sameGrinderProfile(saved: Grind['grinder'], current: Grind['grinder']) {
  const name = saved?.label?.trim()
  if (!saved || !name || !validProfileId(saved.profileId) || saved.profileId !== current?.profileId ||
      saved.id === 'custom' || saved.id !== current?.id ||
      name !== current.label?.trim()) return false
  const model = findGrinder(saved.id)
  return !!model && ![model.id, model.label, ...(model.aliases ?? [])]
    .some(label => label.toLowerCase() === name.toLowerCase())
}

export const grinderLabel = (g: Grind | undefined): string | undefined =>
  g?.grinder ? (findGrinder(g.grinder.id)?.label ?? g.grinder.label ?? g.grinder.id) : undefined

/* Короткая строка для списков: «22 клика · средне-мелкий» (кофемолку — по флагу) */
export function formatGrind(g: Grind | undefined, opts: { withGrinder?: boolean } = {}): string {
  if (!g) return ''
  return [
    opts.withGrinder ? grinderLabel(g) : undefined,
    g.setting,
    g.size ? SIZE_LABEL[g.size] : undefined,
  ].filter(Boolean).join(' · ')
}
