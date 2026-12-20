// Canonical, browser-safe CoffeeJSON snapshot. No compatibility or driver claims.
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const VERSION = /^\d{4}-\d{2}-\d{2}$/

function snapshot(sourceVersion, rows) {
  if (typeof sourceVersion !== 'string' || !VERSION.test(sourceVersion)) throw new Error('некорректная версия реестра')
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 2000) throw new Error('некорректное число моделей')
  const seen = new Set()
  const models = rows.map(row => {
    const { id, label, roles } = row ?? {}
    if (typeof id !== 'string' || id.length > 80 || !SLUG.test(id) || seen.has(id)) throw new Error('некорректный или повторяющийся id')
    if (typeof label !== 'string' || !label.trim() || label.length > 120 || /[\x00-\x1f\x7f]/.test(label)) throw new Error('некорректное название модели')
    if (!Array.isArray(roles) || roles.length < 1 || roles.length > 20 ||
        roles.some(role => typeof role !== 'string' || role.length > 48 || !SLUG.test(role)) ||
        new Set(roles).size !== roles.length) throw new Error('некорректные категории модели')
    seen.add(id)
    return { id, label, roles: [...roles].sort() }
  })
  models.sort((a, b) => a.label.localeCompare(b.label, 'en') || a.id.localeCompare(b.id, 'en'))
  return { sourceVersion, models }
}

export function parseEquipmentRegistry(raw) {
  return snapshot(raw?.version, raw?.gear)
}

export function parseEquipmentSeed(raw) {
  return snapshot(raw?.sourceVersion, raw?.models)
}
