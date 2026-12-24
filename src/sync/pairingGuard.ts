import { mergeData, stableJson } from './merge'
import type { AppData } from './merge'

/* Сравнение результатов существующего mergeData в обоих порядках.
   Если при равном updatedAt локальная и удалённая копии разные, порядок аргументов
   меняет победителя — это скрытое расхождение. Порядок массивов в результате не важен. */
const byJson = (a: unknown, b: unknown): number => {
  const left = stableJson(a)
  const right = stableJson(b)
  return left < right ? -1 : left > right ? 1 : 0
}

export function canonicalPairData(data: AppData): AppData {
  return {
    ...data,
    recipes: [...data.recipes].sort(byJson),
    sessions: [...data.sessions].sort(byJson),
    beans: [...data.beans].sort(byJson),
    logs: [...data.logs].sort(byJson),
    grindChecks: [...data.grindChecks].sort(byJson),
    dialInProfiles: [...data.dialInProfiles].sort(byJson),
    photoProfiles: [...data.photoProfiles].sort(byJson),
    deleted: Object.fromEntries(Object.entries(data.deleted).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  }
}

export function assertConvergentPairMerge(local: AppData, remote: AppData): void {
  const forward = mergeData(local, remote)
  const backward = mergeData(remote, local)
  if (stableJson(canonicalPairData(forward)) === stableJson(canonicalPairData(backward))) return
  throw new Error(
    'Конфликт обмена: одна и та же запись изменена на обоих устройствах с одинаковым временем, ' +
    'но разным содержимым. Данные не объединены и не записаны; измените запись на одном из устройств ' +
    'и повторите обмен.',
  )
}
