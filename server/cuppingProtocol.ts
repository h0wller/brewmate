import type { RoomMethod, RoomSetup } from '../src/cupping/roomWorkflow.js'

// SCA-102-2024 §§6.1–6.3. Only the minimum rest period is timed;
// physical actions, cooling and rounds require host confirmation.
export function cuppingProtocol(method:RoomMethod): Pick<RoomSetup,'protocolVersion'|'steps'|'manualSteps'|'submitFromStage'>|undefined {
  if (method !== 'sca-104-2024') return
  return {
    protocolVersion:'sca-102-2024-host-confirmed-v1',steps:[{label:'Сухой аромат',atSeconds:0}],
    submitFromStage:6,
    manualSteps:[
      {label:'Сухой аромат',hint:'Оцените аромат сухого помола. Подтвердите следующий этап в момент заливки.'},
      {label:'Заливка и аромат настоя',waitSeconds:180,hint:'Дайте корке постоять 3–5 минут. Через 3 минуты можно перейти к её разрушению.'},
      {label:'Разрушение корки и снятие остатков',hint:'Оцените аромат при разрушении корки, затем снимите остатки с поверхности.'},
      {label:'Остывание',hint:'Начните дегустацию, когда кофе остынет примерно до 70 °C. Таймер не измеряет температуру.'},
      {label:'Дегустация · первый проход'},
      {label:'Дегустация · второй проход',hint:'Вернитесь ко вкусу, когда чашки остынут.'},
      {label:'Дегустация · третий проход',hint:'Сверьте впечатления на более остывшем кофе и завершите карточки.'},
    ],
  }
}
