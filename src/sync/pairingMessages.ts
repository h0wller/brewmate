/* Тексты ошибок границы обмена по QR. Серверные детали не показываем. */
export const PAIR_ERROR_MESSAGES = {
  SYNC_PAIR_NOT_FOUND: 'Сессия обмена не найдена или уже истекла. Создайте новый QR на старом устройстве.',
  SYNC_PAIR_QR_EXPIRED: 'Срок действия QR истёк. Покажите новый QR на старом устройстве.',
  SYNC_PAIR_REVOKED: 'Доступ устройства отозван. Продолжить обмен нельзя.',
  SYNC_PAIR_CLAIMED: 'К этой сессии уже подключено устройство. Отзовите доступ или создайте новый QR.',
  SYNC_PAIR_TOO_LARGE: 'Журнал слишком большой для обмена по QR.',
  SYNC_PAIR_ADMISSION: 'Сервер не принял одноразовый допуск к созданию сессии. Проверьте код допуска на старом устройстве.',
  SYNC_PAIR_UNAVAILABLE: 'Сервер обмена временно недоступен. Повторите попытку.',
} as const

export function pairErrorText(status: number, code?: string): string {
  if (code === 'pair-not-found' || code === 'pair-expired') return PAIR_ERROR_MESSAGES.SYNC_PAIR_NOT_FOUND
  if (code === 'qr-expired') return PAIR_ERROR_MESSAGES.SYNC_PAIR_QR_EXPIRED
  if (code === 'qr-used') return 'Этот QR уже использован другим устройством. Покажите новый QR на старом устройстве.'
  if (code === 'qr-rejected') return 'QR не подходит к этой сессии. Покажите новый QR на старом устройстве.'
  if (code === 'key-rejected' || code === 'access-revoked') return 'Доступ устройства отклонён или отозван.'
  if (code === 'key-required' || code === 'host-required' || code === 'origin-rejected') return 'Сервер не принял доступ устройства.'
  if (code === 'admission-required' || code === 'admission-used') return 'Сервер не принял одноразовый допуск к созданию сессии. Проверьте код допуска на старом устройстве.'
  if (code === 'already-claimed') return 'К этой сессии уже подключено устройство. Отзовите доступ или создайте новый QR.'
  if (code === 'snapshot-too-large' || status === 413) return PAIR_ERROR_MESSAGES.SYNC_PAIR_TOO_LARGE
  if (code === 'pair-busy' || status === 503) return PAIR_ERROR_MESSAGES.SYNC_PAIR_UNAVAILABLE
  return PAIR_ERROR_MESSAGES.SYNC_PAIR_UNAVAILABLE
}
