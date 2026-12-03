export function syncConfigSaveWarning(saved: boolean): string {
  return saved ? '' : ' Настройки подключения на устройстве не сохранились.'
}

export interface SyncFailureLike {
  code?: string
  message: string
}

/* Map raw Data API errors to user-facing Russian text. The server message is
   never shown: it can contain SQLSTATE, table names and trigger internals. */
const SYNC_ERROR_MESSAGES: Record<string, string> = {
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
