import type { RoomMethod, RoomSetup } from '../src/cupping/roomWorkflow.js'

// SCA-102-2024 §§6.1–6.3. Only time since entering the stage is timed;
// physical actions, cooling and rounds require host confirmation.
export function cuppingProtocol(method:RoomMethod): Pick<RoomSetup,'protocolVersion'|'steps'|'manualSteps'|'submitFromStage'>|undefined {
  if (method === 'sca-2004') return
  return {
    protocolVersion:'sca-102-2024-host-confirmed-v1',steps:[{label:'Сухой аромат',atSeconds:0}],
    submitFromStage:6,
    manualSteps:[
      {label:'Сухой аромат',hint:'Оцените сухой аромат. Подтвердите заливку.'},
      {label:'Заливка и аромат настоя',waitSeconds:180,hint:'Корка каждой чашки должна оставаться нетронутой 3–5 минут после заливки.'},
      {label:'Разрушение корки и снятие остатков',hint:'Разрушьте корку, оцените аромат, снимите остатки.'},
      {label:'Остывание',hint:'Дегустация примерно при 70 °C. Таймер не измеряет температуру.'},
      {label:'Дегустация · первый проход'},
      {label:'Дегустация · второй проход',hint:'Вернитесь ко вкусу, когда чашки остынут.'},
      {label:'Дегустация · третий проход',hint:'Сверьте впечатления на более остывшем кофе и завершите карточки.'},
    ],
  }
}
