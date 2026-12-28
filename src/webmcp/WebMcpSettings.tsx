import { useId } from 'react'
import { getWebMcpContext } from './brewStatus'
import { setTimerReadConsent, useTimerReadConsent } from './useWebMcpTimerStatus'

export function WebMcpSettings() {
  const {enabled, failed} = useTimerReadConsent()
  const help = useId()
  if (!getWebMcpContext()) return null
  return <section aria-label="WebMCP · эксперимент">
    <h3>WebMCP · эксперимент</h3>
    <label className="settings-row" style={{minHeight:44,justifyContent:'start',gap:8}}>
      <input type="checkbox" checked={enabled} aria-describedby={help} style={{width:20,height:20,flex:"none",padding:0,margin:0}}
        onChange={event => setTimerReadConsent(event.currentTarget.checked)} />
      Разрешить чтение таймера
    </label>
    <p id={help} className="settings-summary">Только время открытого таймера до перезагрузки. Помощник браузера может передать эти числа своему сервису. Журнал, управление и микрофон недоступны.</p>
    {failed && <p role="status" className="settings-feedback small">Не удалось подключить инструмент. Можно включить заново.</p>}
  </section>
}
