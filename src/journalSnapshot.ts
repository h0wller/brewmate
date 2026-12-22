import type { AppData } from './sync/merge'
import { loadChecks, loadPhotoProfiles } from './grind/store'
import { loadDialInProfiles } from './beans/dialInProfile'
import {
  assertLocalJournalWritable, loadRecipeListSnapshot, loadSessions,
  readJournalForBackup, readStoredBeans, readStoredDeleted,
} from './storage'

/* Свежий полный снимок всех разделов, которые переносятся между устройствами,
   читается из storage, а не из React-проекции вкладки. Другая вкладка могла
   сохранить чашку или рецепт после того, как этот экран был отрисован. */
export function freshJournalSnapshot(assertBeansIdle: () => void): AppData {
  assertBeansIdle()
  assertLocalJournalWritable()
  const journal = readJournalForBackup()
  if (journal.entries === null) throw new Error('Исходный журнал несовместим. Действие остановлено, данные не перезаписаны.')
  const recipeList = loadRecipeListSnapshot()
  if (recipeList.raw === undefined) throw new Error('Не удалось прочитать рецепты. Действие остановлено, данные не перезаписаны.')
  return {
    recipes: recipeList.recipes,
    sessions: loadSessions(),
    beans: readStoredBeans(),
    logs: journal.entries,
    grindChecks: loadChecks(),
    dialInProfiles: loadDialInProfiles(),
    photoProfiles: loadPhotoProfiles(),
    deleted: readStoredDeleted(),
  }
}
