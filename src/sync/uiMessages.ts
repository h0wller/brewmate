import { PAIR_ERROR_MESSAGES } from './pairingMessages'

export function syncConfigSaveWarning(saved: boolean): string {
  return saved ? '' : ' Настройки подключения на устройстве не сохранились.'
}

/* Server commit and local apply are separate outcomes: a failed apply must not
   read as full success even though the server already has the data. */
export function syncCompletion(failed: string[], configSaved: boolean): { apply: boolean; message: string } {
  if (failed.length) {
    return {
      apply: false,
      message: '⚠️ Серверная синхронизация завершена, но локально не сохранены: ' + failed.join(', ') + '. Данные могли сохраниться частично; проверьте резервную копию.',
    }
  }
  return {
    apply: true,
    message: '✅ Готово: данные синхронизированы с сервером и сохранены на устройстве.' + syncConfigSaveWarning(configSaved),
  }
}


export interface SyncFailureLike {
  code?: string
  message: string
}

/* Map raw Data API errors to user-facing Russian text. The server message is
   never shown: it can contain SQLSTATE, table names and trigger internals. */
const SYNC_ERROR_MESSAGES: Record<string, string> = {
  ...PAIR_ERROR_MESSAGES,
  SYNC_CLIENT_UPGRADE_REQUIRED: 'Это устройство использует устаревшую версию BrewMate. Обновите страницу и повторите синхронизацию.',
  SYNC_CAS_CONFLICT: 'Данные синхронизации изменились на другом устройстве. Синхронизация повторится с новыми данными.',
  SYNC_CAS_TOKEN_REQUIRED: 'Не удалось подтвердить версию данных. Обновите страницу и повторите синхронизацию.',
  SYNC_CAS_TOKEN_INVALID: 'Сервер не принял версию данных. Обновите страницу и повторите синхронизацию.',
  SYNC_CAS_METHOD_REQUIRED: 'Сервер отклонил способ записи. Обновите страницу и повторите синхронизацию.',
  SYNC_CAS_HEADERS_INVALID: 'Сервер не принял параметры запроса. Повторите синхронизацию.',
}

export function syncFailureMessage(error: SyncFailureLike): string {
  const marker = /^SYNC_[A-Z_]+/.exec(error.message ?? '')?.[0]
  if (marker && SYNC_ERROR_MESSAGES[marker]) return SYNC_ERROR_MESSAGES[marker]
  if (error.code === '42501') {
    return 'Недостаточно прав на запись данных синхронизации. Проверьте настройки доступа.'
  }
  return 'Не удалось синхронизировать данные. Проверьте подключение и повторите попытку.'
}
