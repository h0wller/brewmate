import { stableJson } from './merge'
import type { AppData } from './merge'

/* Короткая сводка изменений журнала для импорта и обмена по QR. */
export function dataChangesSummary(before: AppData, after: AppData): string {
  let added = 0, updated = 0, removed = 0
  for (const section of ['recipes', 'beans', 'logs', 'sessions'] as const) {
    const previous = new Map<string, unknown>(before[section].map(record => [record.id, record]))
    for (const record of after[section]) {
      if (!previous.has(record.id)) added++
      else if (stableJson(previous.get(record.id)) !== stableJson(record)) updated++
      previous.delete(record.id)
    }
    removed += previous.size
  }
  return `Рецепты, зерно, заваривания и каппинги: добавлено ${added}, обновлено ${updated}, удалено ${removed}.`
}
