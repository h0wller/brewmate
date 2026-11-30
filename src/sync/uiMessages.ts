export function syncConfigSaveWarning(saved: boolean): string {
  return saved ? '' : ' Настройки подключения на устройстве не сохранились.'
}
